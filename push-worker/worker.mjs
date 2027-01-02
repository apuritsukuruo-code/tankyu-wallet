import { createECDH } from 'node:crypto';
import webpush from 'web-push';

const DAY = 86400000;
const MAX_BODY = 8192;
export const MAX_LATE = 15 * 60000;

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

export function validateSnapshot(value, now, extended = false) {
  if (!exactKeys(value, ['subscription', 'days']) || !Array.isArray(value.days) || value.days.length > (extended ? 92 : 4)) return null;
  const { subscription, days } = value;
  if (!exactKeys(subscription, ['endpoint', 'keys']) || !validEndpoint(subscription.endpoint) ||
      !exactKeys(subscription.keys, ['auth', 'p256dh']) ||
      !base64url(subscription.keys.auth, 16) || !base64url(subscription.keys.p256dh, 65) ||
      Buffer.from(subscription.keys.p256dh, 'base64url')[0] !== 4) return null;
  const seen = new Set();
  for (const day of days) {
    if (!exactKeys(day, ['id', 'at']) || typeof day.id !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}$/.test(day.id) || !Number.isSafeInteger(day.at) ||
        day.at < now - MAX_LATE || day.at > now + (extended ? 90 : 3) * DAY || seen.has(day.id)) return null;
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
    if (!['/device', '/test', '/scheduled-test', '/status'].includes(path)) return respond(404);
    if (method === 'OPTIONS') return respond(204);
    if (path === '/device' ? !['PUT', 'DELETE'].includes(method) : method !== 'POST') return respond(405);
    const auth = /^Bearer ([a-f0-9]{64})$/.exec(request.headers.get('Authorization') || '');
    if (!auth) return respond(401);
    const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
    if (!(await env.IP_LIMIT.limit({ key: ip })).success) return respond(429);
    if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY || !env.VAPID_SUBJECT) return respond(503);
    const id = env.DEVICES.idFromName(auth[1]);
    const v = new URL(request.url).searchParams.get('v');
    const body = method === 'PUT' ? JSON.stringify(await readSnapshot(request)) : undefined;
    if (method === 'PUT' && !validateSnapshot(JSON.parse(body), Date.now(), v === '3')) return respond(400);
    const version = ['2','3'].includes(v) ? '?v=' + v : '';
    const forwarded = await env.DEVICES.get(id).fetch('https://device.internal' + path + version, { method, body });
    if (forwarded.headers.has('Content-Type') && forwarded.ok) {
      headers.set('Content-Type', 'application/json');
      return new Response(forwarded.body, { status: forwarded.status, headers });
    }
    return respond(forwarded.status);
  },
};

const RETRIES = [60000, 180000];
const LEASE = 60000;
const TEST_DELAY = 180000;

// Both alarm labels encode to 28 characters without padding. Keep the immediate test as the control.
const TOPICS = Object.freeze({
  test: 'wallet-test',
  'scheduled-test': Buffer.from('wallet-scheduled-test').toString('base64url'),
  review: Buffer.from('wallet-pending-review').toString('base64url'),
});

function logEvent(event, kind, attempts = 0) {
  console.info('wallet_alarm', { event, kind, attempts });
}

function wakeAt(job) {
  return job.lease || job.retryAt || job.at;
}

function describe(job) {
  if (!job) return null;
  const { at, attempts = 0, retryAt = null, status = 'scheduled', updated = null } = job;
  return { at, attempts, retryAt, status, updated, delivery: job.delivery || null };
}

function finish(state, job, status, now) {
  const result = { at: job.at, attempts: job.attempts || 0, status, updated: now, delivery: job.delivery || null };
  if (job === state.test) {
    delete state.test;
    state.testResult = result;
  } else {
    state.days = state.days.filter(day => day !== job);
    // Legacy sent timestamps also act as deduplication markers. Only accepted pushes go there.
    if (status === 'accepted') state.sent[job.id] = now;
    else state.closed[job.id] = now;
    state.last = result;
  }
}

function syncDays(state, days, now, modern) {
  const old = new Map(state.days.map(job => [job.id, job]));
  const next = [];
  for (const day of days) {
    if (state.sent[day.id] || state.closed[day.id]) continue;
    const job = old.get(day.id);
    old.delete(day.id);
    // Never reset an in-flight attempt, backoff or deadline on resync.
    if (job?.attempts) {
      delete job.cancelled;
      next.push(job);
    } else next.push(day);
  }
  for (const job of old.values()) {
    // v1 clients omit days after 10 minutes, even when still pending.
    if (!modern && now > job.at + 600000 && now <= job.at + MAX_LATE) next.push(job);
    else if (job.lease) {
      job.cancelled = true;
      next.push(job);
    }
  }
  state.days = next;
}

function vapidProblem(env, apple) {
  const { VAPID_PUBLIC_KEY: publicKey, VAPID_PRIVATE_KEY: privateKey, VAPID_SUBJECT: subject } = env;
  if (!base64url(publicKey, 65) || Buffer.from(publicKey, 'base64url')[0] !== 4) return 'invalid_public_key';
  if (!base64url(privateKey, 32)) return 'invalid_private_key';
  try {
    const contact = new URL(subject);
    const validContact = contact.protocol === 'mailto:'
      ? /^[^\s@]+@[^\s@]+$/.test(contact.pathname)
      : contact.protocol === 'https:' && !!contact.hostname && !contact.username && !contact.password &&
        (!apple || !['localhost', '127.0.0.1', '[::1]'].includes(contact.hostname));
    if (!validContact) return 'invalid_subject';
  } catch {
    return 'invalid_subject';
  }
  const key = createECDH('prime256v1');
  try {
    key.setPrivateKey(Buffer.from(privateKey, 'base64url'));
  } catch (error) {
    if (error.code === 'ERR_CRYPTO_INVALID_KEYTYPE') return 'invalid_private_key';
    throw error;
  }
  return key.getPublicKey().toString('base64url') === publicKey ? null : 'key_pair_mismatch';
}

const providerReasons = new Set([
  'BadJwtToken', 'BadAuthorizationHeader', 'BadVapidPublicKey', 'VapidPkHashMismatch',
  'BadWebPushTopic', 'BadPath', 'MethodNotAllowed', 'IdleTimeout', 'Shutdown',
  'BadWebPushRequest', 'BadTtl', 'BadUrgency', 'BadTopic', 'BadContentEncoding',
  'BadDeviceToken', 'Unregistered', 'ExpiredToken', 'Unauthorized', 'Forbidden',
  'PayloadTooLarge', 'TooManyRequests', 'InternalServerError', 'ServiceUnavailable',
]);

async function providerReason(response) {
  if (!response.body) return 'unavailable';
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let text = '';
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 4096) return 'response_too_large';
      text += decoder.decode(value, { stream: true });
    }
    const body = (text + decoder.decode()).trim();
    if (!body) return 'unavailable';
    // Only exact documented codes may reach logs. Never echo a message or body.
    if (providerReasons.has(body)) return body;
    let parsed;
    try { parsed = JSON.parse(body); } catch { return 'non_json_response'; }
    const reason = parsed?.reason;
    if (typeof reason !== 'string') return 'missing_reason';
    return providerReasons.has(reason) ? reason : 'unrecognized';
  } catch {
    return 'unreadable_response';
  } finally {
    await reader.cancel().catch(() => {});
  }
}

function safeException(error) {
  const names = ['TypeError', 'RangeError', 'Error', 'AbortError', 'TimeoutError', 'NotSupportedError'];
  const codes = ['ERR_NOT_IMPLEMENTED', 'ERR_INVALID_ARG_TYPE', 'ERR_OSSL_UNSUPPORTED', 'ERR_CRYPTO_INVALID_KEYTYPE'];
  return {
    exception: names.includes(error?.name) ? error.name : 'Other',
    ...(codes.includes(error?.code) ? { code: error.code } : {}),
  };
}

export class ReviewDevice {
  constructor(context, env) {
    this.context = context;
    this.storage = context.storage;
    this.env = env;
  }

  async get() {
    const state = await this.storage.get('device') ||
      { subscription: null, days: [], sent: {}, expires: 0, nextTest: 0 };
    state.closed ||= {};
    return state;
  }

  async put(state, now) {
    const dates = state.days.map(wakeAt);
    if (state.test) dates.push(wakeAt(state.test));
    for (const markers of [state.sent, state.closed]) {
      for (const [id, at] of Object.entries(markers)) {
        if (at + 4 * DAY <= now) delete markers[id];
        else dates.push(at + 4 * DAY);
      }
    }
    if (state.subscription) dates.push(state.expires);
    // Submit both writes together under the Durable Object storage output gate.
    if (!dates.length) {
      await Promise.all([this.storage.delete('device'), this.storage.deleteAlarm()]);
      return;
    }
    await Promise.all([
      this.storage.put('device', state),
      this.storage.setAlarm(Math.max(now, Math.min(...dates))),
    ]);
  }

  async report(state) {
    const alarmAt = await this.storage.getAlarm();
    return Response.json({
      registered: !!state.subscription, syncedAt: state.syncedAt || null, alarmAt,
      days: state.days.filter(job => !job.cancelled).map(describe),
      last: describe(state.last), test: describe(state.test || state.testResult),
      maxRetries: RETRIES.length,
    });
  }

  async fetch(request) {
    const url = new URL(request.url);
    const version = url.searchParams.get('v');
    const modern = ['2','3'].includes(version);
    const snapshot = request.method === 'PUT' ? await request.json() : null;
    const result = await this.context.blockConcurrencyWhile(async () => {
      const now = Date.now();
      const state = await this.get();
      if (request.method === 'DELETE') {
        for (const job of state.days) if (job.lease) state.closed[job.id] = now;
        await this.put({ subscription: null, days: [], sent: state.sent, closed: state.closed }, now);
        return reply(204);
      }
      if (request.method === 'PUT') {
        state.subscription = snapshot.subscription;
        // An older client cannot represent long schedules. Do not erase
        // those reservations on a background sync from an older tab.
        const days = snapshot.days;
        if (version !== '3') {
          const ids = new Set(days.map(day => day.id));
          for (const job of state.days) {
            if (job.at > now + 3 * DAY && !ids.has(job.id)) days.push(job);
          }
        }
        syncDays(state, days, now, modern);
        state.expires = now + 90 * DAY;
        state.syncedAt = now;
        await this.put(state, now);
        logEvent('sync', 'review');
        return modern ? this.report(state) : reply(204);
      }
      if (url.pathname === '/status') return this.report(state);
      if (!state.subscription) return reply(404);
      if (url.pathname === '/scheduled-test') {
        if (!state.test) {
          if (state.testResult?.updated + 60000 > now) return reply(429);
          state.test = { at: now + TEST_DELAY };
          await this.put(state, now);
          logEvent('scheduled', 'scheduled-test');
        }
        return this.report(state);
      }
      if (url.pathname !== '/test') return reply(404);
      if (state.nextTest > now) return reply(429);
      state.nextTest = now + 60000;
      await this.put(state, now);
      return state.subscription;
    });
    if (result instanceof Response) return result;
    const outcome = await this.send(result, 'test');
    return reply(outcome.status === 'accepted' ? 202 : 502);
  }

  async alarm() {
    const claim = await this.context.blockConcurrencyWhile(async () => {
      const now = Date.now();
      const state = await this.get();
      logEvent('alarm', 'device');
      if (state.expires <= now) {
        state.subscription = null;
        state.days = [];
        delete state.test;
      }
      let claim;
      for (const job of [...state.days, state.test].filter(Boolean)) {
        if (wakeAt(job) > now) continue;
        const kind = job === state.test ? 'scheduled-test' : 'review';
        if (job.lease || now > job.at + MAX_LATE) {
          // A crash after dispatch may have lost the provider response.
          const status = job.lease ? 'unknown' : 'expired';
          logEvent(status, kind, job.attempts);
          finish(state, job, status, now);
        } else if (!claim && state.subscription) {
          job.status = 'sending';
          job.attempts = (job.attempts || 0) + 1;
          job.lease = now + LEASE;
          delete job.retryAt;
          delete job.delivery;
          claim = { kind, id: job.id, lease: job.lease, subscription: state.subscription };
        }
      }
      await this.put(state, now);
      return claim;
    });
    if (!claim) return;
    const { kind, id, lease, subscription } = claim;
    const outcome = await this.send(subscription, kind);
    await this.context.blockConcurrencyWhile(async () => {
      const now = Date.now();
      const state = await this.get();
      const job = kind === 'review' ? state.days.find(day => day.id === id) : state.test;
      if (!job || job.lease !== lease) return;
      if (outcome.delivery) job.delivery = outcome.delivery;
      const delay = RETRIES[job.attempts - 1];
      const retryAt = Math.max(now + delay, outcome.retryAfter || 0);
      if (outcome.transient && !job.cancelled && delay !== undefined && retryAt <= job.at + MAX_LATE) {
        delete job.lease;
        Object.assign(job, { status: 'failed', updated: now, retryAt });
        logEvent('retry_scheduled', kind, job.attempts);
      } else {
        logEvent(outcome.status, kind, job.attempts);
        finish(state, job, outcome.status, now);
      }
      await this.put(state, now);
    });
  }

  async send(subscription, kind) {
    let stage = 'vapid';
    const endpoint = subscription?.endpoint;
    const provider = validEndpoint(endpoint) && new URL(endpoint).hostname.endsWith('.push.apple.com') ? 'apple' : 'other';
    const log = (reason, details = {}) => console.warn('wallet_push_failed', { kind, provider, stage, reason, ...details });
    try {
      if (!validEndpoint(endpoint)) {
        stage = 'request_generation';
        log('invalid_endpoint');
        return { status: 'failed' };
      }
      const problem = vapidProblem(this.env, provider === 'apple');
      if (problem) {
        log(problem);
        return { status: 'failed' };
      }
      stage = 'request_generation';
      const request = webpush.generateRequestDetails(subscription, JSON.stringify({ kind }), {
        TTL: kind === 'test' ? 60 : 600,
        urgency: 'normal',
        topic: TOPICS[kind],
        vapidDetails: {
          subject: this.env.VAPID_SUBJECT,
          publicKey: this.env.VAPID_PUBLIC_KEY,
          privateKey: this.env.VAPID_PRIVATE_KEY,
        },
      });
      stage = 'transport';
      const response = await fetch(request.endpoint, {
        method: request.method,
        headers: request.headers,
        body: request.body,
        redirect: 'manual',
        signal: AbortSignal.timeout(10000),
      });
      stage = 'provider_response';
      // Keep only fixed header values, HTTP status and a sanitized reason.
      const delivery = { provider, httpStatus: response.status, topic: TOPICS[kind] };
      if (response.ok) {
        console.info('wallet_push_accepted', { kind, ...delivery });
        return { status: 'accepted', delivery };
      }
      delivery.reason = response.status >= 300 && response.status < 400
        ? 'redirect_refused' : await providerReason(response);
      log(delivery.reason, { status: response.status, topic: delivery.topic });
      if ([404, 410].includes(response.status) && kind !== 'scheduled-test') {
        stage = 'subscription_cleanup';
        await this.context.blockConcurrencyWhile(async () => {
          const state = await this.get();
          if (state.subscription?.endpoint !== subscription.endpoint) return;
          state.subscription = null;
          state.days = state.days.filter(job => job.lease);
          delete state.test;
          await this.put(state, Date.now());
        });
      }
      const wait = response.headers.get('Retry-After');
      const retryAfter = /^\d+$/.test(wait) ? Date.now() + Number(wait) * 1000 : Date.parse(wait);
      return { status: 'failed', delivery, transient: [408, 429, 500, 502, 503, 504].includes(response.status), retryAfter };
    } catch (error) {
      log('exception', safeException(error));
      return { status: stage === 'transport' ? 'unknown' : 'failed' };
    }
  }
}
