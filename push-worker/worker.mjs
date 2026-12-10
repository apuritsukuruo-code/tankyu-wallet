import webpush from 'web-push';

const DAY = 86400000;
const MAX_BODY = 8192;
const MAX_LATE = 15 * 60000;

function reply(status) {
  return new Response(null, { status });
}

function base64url(value, bytes) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value)) return false;
  const decoded = Buffer.from(value, 'base64url');
  return decoded.length === bytes && decoded.toString('base64url') === value;
}

function exactKeys(value, keys) {
  return value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function validEndpoint(value) {
  if (typeof value !== 'string' || value.length > 2048) return false;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.port || url.username || url.password || url.hash) return false;
    if (url.hostname === 'fcm.googleapis.com') return url.pathname.startsWith('/fcm/send/');
    if (url.hostname === 'updates.push.services.mozilla.com') return url.pathname.startsWith('/wpush/');
    if (url.hostname === 'web.push.apple.com' || url.hostname.endsWith('.push.apple.com')) return url.pathname.length > 1;
    if (url.hostname.endsWith('.notify.windows.com')) return url.pathname.length > 1;
    return false;
  } catch {
    return false;
  }
}

export function validateSnapshot(value, now) {
  if (!exactKeys(value, ['subscription', 'days']) || !Array.isArray(value.days) || value.days.length > 4) return null;
  const { subscription, days } = value;
  if (!exactKeys(subscription, ['endpoint', 'keys']) || !validEndpoint(subscription.endpoint) ||
      !exactKeys(subscription.keys, ['auth', 'p256dh']) ||
      !base64url(subscription.keys.auth, 16) || !base64url(subscription.keys.p256dh, 65) ||
      Buffer.from(subscription.keys.p256dh, 'base64url')[0] !== 4) return null;
  const seen = new Set();
  for (const day of days) {
    if (!exactKeys(day, ['id', 'at']) || typeof day.id !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}$/.test(day.id) || !Number.isSafeInteger(day.at) ||
        day.at < now - MAX_LATE || day.at > now + 3 * DAY || seen.has(day.id)) return null;
    const date = Date.parse(day.id + 'T00:00:00Z');
    if (!Number.isFinite(date) || new Date(date).toISOString().slice(0, 10) !== day.id ||
        day.at < date - 14 * 3600000 || day.at >= date + 36 * 3600000) return null;
    seen.add(day.id);
  }
  return value;
}

async function readSnapshot(request) {
  if (request.headers.get('Content-Type') !== 'application/json' || !request.body) return null;
  const reader = request.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let text = '';
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY) {
        await reader.cancel();
        return null;
      }
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  } catch {
    return null;
  }
}

export default {
  async fetch(request, env) {
    if (request.headers.get('Origin') !== env.ALLOWED_ORIGIN) return reply(403);
    const headers = new Headers({
      'Access-Control-Allow-Origin': env.ALLOWED_ORIGIN,
      'Access-Control-Allow-Methods': 'PUT, DELETE, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type',
      'Access-Control-Max-Age': '600',
      'Cache-Control': 'no-store',
      Vary: 'Origin',
    });
    const respond = status => new Response(null, { status, headers });
    const path = new URL(request.url).pathname;
    const method = request.method;
    if (path !== '/device' && path !== '/test') return respond(404);
    if (method === 'OPTIONS') return respond(204);
    if (path === '/device' ? !['PUT', 'DELETE'].includes(method) : method !== 'POST') return respond(405);
    const auth = /^Bearer ([a-f0-9]{64})$/.exec(request.headers.get('Authorization') || '');
    if (!auth) return respond(401);
    const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
    if (!(await env.IP_LIMIT.limit({ key: ip })).success) return respond(429);
    if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY || !env.VAPID_SUBJECT) return respond(503);
    const id = env.DEVICES.idFromName(auth[1]);
    const body = method === 'PUT' ? JSON.stringify(await readSnapshot(request)) : undefined;
    if (method === 'PUT' && !validateSnapshot(JSON.parse(body), Date.now())) return respond(400);
    const forwarded = await env.DEVICES.get(id).fetch('https://device.internal' + path, { method, body });
    return respond(forwarded.status);
  },
};

export function claimReminders(state, now) {
  const due = state.days.filter(day => day.at <= now && !state.sent[day.id]);
  for (const { id } of due) state.sent[id] = now;
  state.days = state.days.filter(day => day.at > now && !state.sent[day.id]);
  return due.some(day => now - day.at <= MAX_LATE);
}

export class ReviewDevice {
  constructor(context, env) {
    this.context = context;
    this.storage = context.storage;
    this.env = env;
  }

  async get() {
    return await this.storage.get('device') || { subscription: null, days: [], sent: {}, expires: 0, nextTest: 0 };
  }

  async put(state, now) {
    state.sent = Object.fromEntries(Object.entries(state.sent).filter(([, at]) => at + 4 * DAY > now));
    const dates = [...state.days.map(day => day.at), ...Object.values(state.sent).map(at => at + 4 * DAY)];
    if (state.subscription) dates.push(state.expires);
    if (!dates.length) {
      await this.storage.delete('device');
      await this.storage.deleteAlarm();
      return;
    }
    await this.storage.put('device', state);
    await this.storage.setAlarm(Math.max(now, Math.min(...dates)));
  }

  async fetch(request) {
    const now = Date.now();
    const path = new URL(request.url).pathname;
    const snapshot = request.method === 'PUT' ? await request.json() : null;
    const result = await this.context.blockConcurrencyWhile(async () => {
      const state = await this.get();
      if (request.method === 'DELETE') {
        state.subscription = null;
        state.days = [];
        state.nextTest = 0;
        await this.put(state, now);
        return { status: 204 };
      }
      if (request.method === 'PUT') {
        state.subscription = snapshot.subscription;
        state.days = snapshot.days.filter(day => !state.sent[day.id]);
        state.expires = now + 90 * DAY;
        await this.put(state, now);
        return { status: 204 };
      }
      if (path !== '/test' || !state.subscription) return { status: 404 };
      if (state.nextTest > now) return { status: 429 };
      state.nextTest = now + 60000;
      await this.put(state, now);
      return { status: 202, subscription: state.subscription };
    });
    if (result.subscription) {
      const delivered = await this.send(result.subscription, 'test');
      if (!delivered) return reply(502);
    }
    return reply(result.status);
  }

  async alarm() {
    const now = Date.now();
    const subscription = await this.context.blockConcurrencyWhile(async () => {
      const state = await this.get();
      if (state.expires <= now) { state.subscription = null; state.days = []; }
      // 送信前に確定し、応答が不明な場合にも同じ月日へ再送しない。
      const shouldSend = claimReminders(state, now);
      await this.put(state, now);
      return shouldSend ? state.subscription : null;
    });
    if (subscription) await this.send(subscription, 'review');
  }

  async send(subscription, kind) {
    try {
      const request = webpush.generateRequestDetails(subscription, JSON.stringify({ kind }), {
        TTL: kind === 'test' ? 60 : 600,
        urgency: 'normal',
        topic: 'wallet-' + kind,
        vapidDetails: {
          subject: this.env.VAPID_SUBJECT,
          publicKey: this.env.VAPID_PUBLIC_KEY,
          privateKey: this.env.VAPID_PRIVATE_KEY,
        },
      });
      const response = await fetch(request.endpoint, {
        method: request.method,
        headers: request.headers,
        body: request.body,
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
      });
      if ([404, 410].includes(response.status)) {
        await this.context.blockConcurrencyWhile(async () => {
          const state = await this.get();
          if (state.subscription?.endpoint !== subscription.endpoint) return;
          state.subscription = null;
          state.days = [];
          await this.put(state, Date.now());
        });
      }
      return response.ok;
    } catch {
      return false;
    }
  }
}
