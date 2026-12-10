import { createECDH, randomBytes } from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import webpush from 'web-push';
import worker, { ReviewDevice, validateSnapshot } from './worker.mjs';

const origin = 'https://example.github.io';
const token = 'a'.repeat(64);
const client = createECDH('prime256v1');
client.generateKeys();
const vapid = webpush.generateVAPIDKeys();
const endpoint = 'https://fcm.googleapis.com/fcm/send/example';
const subscription = {
  endpoint,
  keys: { auth: randomBytes(16).toString('base64url'), p256dh: client.getPublicKey().toString('base64url') },
};

function reminder(at) {
  return { id: new Date(at).toISOString().slice(0, 10), at };
}

test('input validation excludes data unrelated to delivery and rejects unauthorized push hosts', () => {
  const now = Date.now();
  const value = { subscription, days: [reminder(now + 1000)] };
  assert.ok(validateSnapshot(value, now));
  assert.equal(validateSnapshot({ ...value, memo: 'private' }, now), null);
  assert.equal(validateSnapshot({ ...value, subscription: { ...subscription, endpoint: 'https://evil.invalid' } }, now), null);
  assert.equal(validateSnapshot({ ...value, days: [...value.days, ...value.days] }, now), null);
});

test('CORS, bearer validation and rate limits reject requests before device access', async () => {
  const request = (origin, bearer) => new Request('https://test.invalid/device', {
    method: 'DELETE', headers: { Origin: origin, Authorization: bearer },
  });
  const env = { ALLOWED_ORIGIN: origin, IP_LIMIT: { limit: async () => ({ success: false }) } };
  assert.equal((await worker.fetch(request('https://evil.invalid', 'Bearer ' + token), env)).status, 403);
  assert.equal((await worker.fetch(request(origin, 'Bearer guess'), env)).status, 401);
  const capped = await worker.fetch(request(origin, 'Bearer ' + token), env);
  assert.equal(capped.status, 429);
  assert.equal(capped.headers.get('Access-Control-Allow-Origin'), origin);
});

test('device alarm sends once, update replaces reservations, and DELETE removes subscription', async t => {
  const values = new Map();
  let alarm;
  const storage = {
    get: async key => structuredClone(values.get(key)),
    put: async (key, value) => values.set(key, structuredClone(value)),
    delete: async key => values.delete(key),
    setAlarm: async at => { alarm = at; },
    deleteAlarm: async () => { alarm = undefined; },
  };
  const device = new ReviewDevice({ storage, blockConcurrencyWhile: fn => fn() }, {
    VAPID_PUBLIC_KEY: vapid.publicKey,
    VAPID_PRIVATE_KEY: vapid.privateKey,
    VAPID_SUBJECT: 'mailto:developer@example.test',
  });
  const deliveries = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    deliveries.push(options);
    assert.equal(url, endpoint);
    assert.match(options.headers.Authorization, /^vapid /);
    assert.equal(options.redirect, 'error');
    return new Response(null, { status: 201 });
  });
  const upsert = days => device.fetch(new Request('https://device.internal/device', {
    method: 'PUT', body: JSON.stringify({ subscription, days }),
  }));
  const due = reminder(Date.now() - 100);
  await upsert([due]);
  await upsert([]);
  await device.alarm();
  assert.equal(deliveries.length, 0);
  await upsert([due]);
  assert.ok(alarm >= due.at);
  await device.alarm();
  await upsert([due]);
  await device.alarm();
  assert.equal(deliveries.length, 1);
  const testRequest = () => new Request('https://device.internal/test', { method: 'POST' });
  assert.equal((await device.fetch(testRequest())).status, 202);
  assert.equal((await device.fetch(testRequest())).status, 429);
  assert.equal(deliveries.length, 2);
  await device.fetch(new Request('https://device.internal/device', { method: 'DELETE' }));
  assert.equal(values.get('device').subscription, null);
  assert.deepEqual(values.get('device').days, []);
  assert.equal((await device.fetch(testRequest())).status, 404);
});
