import { createECDH, randomBytes } from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import webpush from 'web-push';
import { verifyPush } from './verify-request.mjs';
import worker, { ReviewDevice, validateSnapshot, MAX_LATE } from './worker.mjs';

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
    assert.equal(options.redirect, 'manual');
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

test('push diagnostics distinguish configuration errors, provider errors and transport failures without logging inputs', async t => {
  const records = [];
  t.mock.method(console, 'warn', (event, record) => {
    assert.equal(event, 'wallet_push_failed');
    records.push(record);
  });
  const apple = { ...subscription, endpoint: 'https://web.push.apple.com/private-subscription' };
  const env = {
    VAPID_PUBLIC_KEY: vapid.publicKey,
    VAPID_PRIVATE_KEY: vapid.privateKey,
    VAPID_SUBJECT: 'mailto:private-address@example.test',
  };
  const device = new ReviewDevice({}, env);
  let response;
  const send = t.mock.method(globalThis, 'fetch', async (_url, options) => {
    assert.equal(options.redirect, 'manual');
    if (response instanceof Error) throw response;
    return response;
  });

  const wrongKey = new ReviewDevice({}, { ...env, VAPID_PUBLIC_KEY: webpush.generateVAPIDKeys().publicKey });
  assert.equal((await wrongKey.send(apple, 'test')).status, 'failed');
  const wrongSubject = new ReviewDevice({}, { ...env, VAPID_SUBJECT: 'https://localhost' });
  assert.equal((await wrongSubject.send(apple, 'test')).status, 'failed');
  assert.equal(send.mock.callCount(), 0);

  response = Response.json({ reason: 'BadJwtToken', detail: env.VAPID_SUBJECT }, { status: 403 });
  assert.equal((await device.send(apple, 'test')).status, 'failed');
  response = Response.json({ reason: apple.endpoint }, { status: 400 });
  assert.equal((await device.send(apple, 'test')).status, 'failed');
  response = new Response(null, { status: 302, headers: { Location: apple.endpoint } });
  assert.equal((await device.send(apple, 'test')).status, 'failed');
  response = new TypeError(apple.endpoint + ' ' + env.VAPID_PRIVATE_KEY);
  assert.equal((await device.send(apple, 'test')).status, 'unknown');

  assert.deepEqual(records.map(({ stage, reason, status }) => [stage, reason, status]), [
    ['vapid', 'key_pair_mismatch', undefined],
    ['vapid', 'invalid_subject', undefined],
    ['provider_response', 'BadJwtToken', 403],
    ['provider_response', 'unrecognized', 400],
    ['provider_response', 'redirect_refused', 302],
    ['transport', 'exception', undefined],
  ]);
  assert.equal(records.at(-1).exception, 'TypeError');
  const logged = JSON.stringify(records);
  for (const secret of [apple.endpoint, env.VAPID_SUBJECT, env.VAPID_PRIVATE_KEY, env.VAPID_PUBLIC_KEY]) {
    assert.equal(logged.includes(secret), false);
  }
});

function fixture(t) {
  const at = Date.parse('2026-12-15T11:00:00Z');
  let now = at;
  t.mock.method(Date, 'now', () => now);
  let saved, alarm;
  const storage = {
    get: async () => structuredClone(saved),
    put: async (_, value) => { saved = structuredClone(value); },
    delete: async () => { saved = undefined; },
    getAlarm: async () => alarm,
    setAlarm: async value => { alarm = value; },
    deleteAlarm: async () => { alarm = null; },
  };
  const device = new ReviewDevice({ storage, blockConcurrencyWhile: fn => fn() }, {
    VAPID_PUBLIC_KEY: vapid.publicKey, VAPID_PRIVATE_KEY: vapid.privateKey,
    VAPID_SUBJECT: 'mailto:test@example.test',
  });
  const call = (path, days) => device.fetch(new Request('https://internal/' + path, {
    method: days ? 'PUT' : 'POST', body: days ? JSON.stringify({ subscription, days }) : undefined,
  }));
  return {
    device, at, storage, call, time: minutes => { now = at + minutes * 60000; },
    sync: (days = [reminder(at)]) => call('device?v=2', days).then(r => r.json()),
    status: () => call('status').then(r => r.json()),
  };
}

test('old reservations and legacy 10–15 minute omissions survive restart, explicit v2 cancellation works', async t => {
  const { at, storage, device, sync, call, status, time } = fixture(t);
  await storage.put('device', { subscription, days: [reminder(at)], sent: {}, expires: at + 86400000 });
  time(12);
  await call('device', []);
  assert.equal((await status()).days[0].at, at);
  assert.equal((await sync()).days[0].status, 'scheduled');
  assert.equal((await sync([])).days.length, 0);
  const send = t.mock.method(device, 'send', async () => ({ status: 'accepted' }));
  await device.alarm();
  assert.equal(send.mock.callCount(), 0);
  await sync();
  time(15);
  await device.alarm();
  assert.equal((await sync()).days.length, 0);
  assert.equal((await status()).last.status, 'accepted');
  assert.equal(send.mock.callCount(), 1);
  const snapshot = { subscription, days: [reminder(at)] };
  assert.equal(MAX_LATE, 900000);
  assert.ok(validateSnapshot(snapshot, at + MAX_LATE));
  assert.equal(validateSnapshot(snapshot, at + MAX_LATE + 1), null);
});

test('retry after 429 survives resync, honors Retry-After and stops after two retries', async t => {
  const { device, sync, time, at, status } = fixture(t);
  const requests = t.mock.method(globalThis, 'fetch', async () =>
    new Response(null, { status: 429, headers: { 'Retry-After': '120' } }));
  await sync();
  await device.alarm();
  const failed = await sync();
  assert.equal(failed.days[0].retryAt, at + 120000);
  assert.equal(failed.alarmAt, failed.days[0].retryAt);
  time(1);
  await device.alarm();
  assert.equal(requests.mock.callCount(), 1);
  time(2);
  await device.alarm();
  assert.equal((await sync()).alarmAt, at + 300000);
  time(5);
  await device.alarm();
  await sync();
  await device.alarm();
  assert.equal(requests.mock.callCount(), 3);
  assert.equal((await status()).last.status, 'failed');
  assert.equal((await status()).days.length, 0);
});

test('resync cannot extend deadline or revive failed, expired or ambiguous sends', async t => {
  for (const [minutes, response, expected] of [
    [14.5, 503, 'failed'], [16, null, 'expired'], [1, 403, 'failed'], [1, null, 'unknown'],
  ]) {
    await t.test(expected + minutes, async t => {
      const { device, sync, time } = fixture(t);
      const requests = t.mock.method(globalThis, 'fetch', async () => {
        if (!response) throw new TypeError('connection lost');
        return new Response(null, { status: response });
      });
      await sync();
      time(minutes);
      await device.alarm();
      const report = await sync();
      assert.equal(report.last.status, expected);
      assert.equal(report.days.length, 0);
      await device.alarm();
      assert.equal(requests.mock.callCount(), expected === 'expired' ? 0 : 1);
    });
  }
});

test('in-flight alarm is exclusive, cancellation prevents retry, lost response expires to unknown', async t => {
  for (const crash of [false, true]) await t.test(crash ? 'crash' : 'answer', async t => {
    const { device, sync, time, status, storage } = fixture(t);
    const started = Promise.withResolvers();
    const finish = Promise.withResolvers();
    const send = t.mock.method(device, 'send', () => { started.resolve(); return finish.promise; });
    await sync();
    const running = device.alarm();
    await started.promise;
    assert.deepEqual((await storage.get()).sent, {});
    assert.equal((await sync()).days[0].status, 'sending');
    await device.alarm();
    if (crash) {
      time(1);
      await device.alarm();
      assert.equal((await sync()).last.status, 'unknown');
    } else await sync([]);
    finish.resolve({ status: 'failed', transient: true });
    await running;
    assert.equal((await status()).days.length, 0);
    assert.equal(send.mock.callCount(), 1);
  });
});

test('scheduled test uses a separate alarm job, cannot replace reviews or expose credentials', async t => {
  const { at, device, time, sync, call, status } = fixture(t);
  const days = [reminder(at + 600000)];
  const requests = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 410 }));
  await sync(days);
  await call('scheduled-test');
  time(1);
  await call('scheduled-test');
  assert.equal((await sync(days)).alarmAt, at + 180000);
  time(3);
  await device.alarm();
  const result = await status();
  assert.equal(result.test.status, 'failed');
  assert.equal(result.registered, true);
  assert.equal(result.last, null);
  assert.equal(result.alarmAt, at + 600000);
  assert.equal(requests.mock.callCount(), 1);
  assert.doesNotMatch(JSON.stringify(result), /endpoint|keys|subscription|auth|token/);
});

test('answer during backoff cancels the review but preserves the scheduled test', async t => {
  const { device, sync, time, call, status } = fixture(t);
  const kinds = [];
  t.mock.method(device, 'send', async (_, kind) => {
    kinds.push(kind);
    return kind === 'review' ? { status: 'failed', transient: true } : { status: 'accepted' };
  });
  await sync();
  await call('scheduled-test');
  await device.alarm();
  const report = await status();
  assert.ok(report.days[0].retryAt < report.test.at);
  assert.equal((await sync([])).alarmAt, report.test.at);
  time(3);
  await device.alarm();
  await device.alarm();
  assert.deepEqual(kinds, ['review', 'scheduled-test']);
  assert.equal((await status()).test.status, 'accepted');
});

test('Apple 400 diagnostics keep only documented reasons and distinguish malformed responses', async t => {
  const { device } = fixture(t);
  const apple = { ...subscription, endpoint: 'https://web.push.apple.com/private-subscription' };
  const secret = apple.endpoint + ' ' + token + ' ' + vapid.privateKey;
  const warnings = [];
  t.mock.method(console, 'warn', (_, entry) => warnings.push(entry));
  let body;
  t.mock.method(globalThis, 'fetch', async () => new Response(body, { status: 400 }));
  for (const [input, expected] of [
    ...['BadWebPushTopic', 'BadTtl', 'BadUrgency', 'BadWebPushRequest', 'BadPath',
      'IdleTimeout', 'Shutdown', 'MethodNotAllowed'].map(reason => [JSON.stringify({ reason, detail: secret }), reason]),
    [' BadWebPushTopic\n', 'BadWebPushTopic'],
    [JSON.stringify({ reason: 'BadWebPushTopic ' + secret }), 'unrecognized'],
    [JSON.stringify({ message: secret }), 'missing_reason'],
    ['<html>' + secret, 'non_json_response'],
    [null, 'unavailable'],
    ['x'.repeat(4097) + secret, 'response_too_large'],
    [new Uint8Array([255]), 'unreadable_response'],
  ]) {
    body = input;
    const outcome = await device.send(apple, 'scheduled-test');
    assert.equal(outcome.status, 'failed');
    assert.equal(outcome.transient, false);
    assert.deepEqual(warnings.pop(), {
      provider: 'apple', kind: 'scheduled-test', stage: 'provider_response', status: 400, reason: expected,
      topic: 'd2FsbGV0LXNjaGVkdWxlZC10ZXN0',
    });
  }
});

test('fixed Topics distinguish all three kinds and preserve VAPID, TTL and encrypted payloads', async t => {
  const subject = 'mailto:sender@example.test';
  const device = new ReviewDevice({}, {
    VAPID_PUBLIC_KEY: vapid.publicKey, VAPID_PRIVATE_KEY: vapid.privateKey, VAPID_SUBJECT: subject,
  });
  const apple = { ...subscription, endpoint: 'https://web.push.apple.com/mock' };
  let captured;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    captured = new Request(url, options);
    return new Response(null, { status: 201 });
  });
  const topics = new Set();
  for (const kind of ['test', 'scheduled-test', 'review']) {
    // v1.4.0 values pass the RFC alphabet check, but two cannot be decoded.
    const oldTopic = 'wallet-' + kind;
    assert.match(oldTopic, /^[A-Za-z0-9_-]{1,32}$/);
    const decode = () => atob(oldTopic.replaceAll('-', '+'));
    if (kind === 'test') assert.doesNotThrow(decode);
    else assert.throws(decode, { name: 'InvalidCharacterError' });

    for (const target of [apple, subscription]) {
      captured = undefined;
      assert.equal((await device.send(target, kind)).status, 'accepted');
      const topic = captured.headers.get('Topic');
      assert.match(topic, /^[A-Za-z0-9_-]{1,32}$/);
      if (kind === 'test') assert.equal(topic, 'wallet-test');
      else {
        const label = kind === 'review' ? 'wallet-pending-review' : 'wallet-scheduled-test';
        assert.equal(topic.length, 28);
        assert.equal(atob(topic.replaceAll('-', '+').replaceAll('_', '/')), label);
        assert.equal(Buffer.from(label).toString('base64url'), topic);
      }
      topics.add(topic);
      assert.equal(await verifyPush(captured, client, target, vapid, subject), kind);
    }
  }
  assert.equal(topics.size, 3);
});

test('scheduled Apple rejection survives resync as a safe HTTP result without retry or unsubscribe', async t => {
  const { device, call, sync, storage, time, status } = fixture(t);
  const apple = { ...subscription, endpoint: 'https://web.push.apple.com/private-subscription' };
  await sync([]);
  const saved = await storage.get();
  await storage.put('device', { ...saved, subscription: apple });
  const requests = t.mock.method(globalThis, 'fetch', async () => Response.json(
    { reason: 'BadWebPushTopic', detail: apple.endpoint + token }, { status: 400 }));
  await call('scheduled-test');
  time(3);
  await device.alarm();
  const result = await status();
  assert.equal(result.test.status, 'failed');
  assert.equal(result.test.retryAt, null);
  assert.deepEqual(result.test.delivery, {
    provider: 'apple', httpStatus: 400, reason: 'BadWebPushTopic', topic: 'd2FsbGV0LXNjaGVkdWxlZC10ZXN0',
  });
  assert.deepEqual((await storage.get()).subscription, apple);
  const resync = await device.fetch(new Request('https://internal/device?v=2', {
    method: 'PUT', body: JSON.stringify({ subscription: apple, days: [] }),
  }));
  assert.deepEqual((await resync.json()).test, result.test);
  await device.alarm();
  assert.equal(requests.mock.callCount(), 1);
});

test('v3 permits grouped long schedules, v2 keeps short limits and cannot erase distant jobs', async () => {
  const now=Date.now();
  const days=[1,3,5,7,14,30,89].map(d=>reminder(now+d*86400000));
  assert.equal(validateSnapshot({subscription,days},now),null);
  assert.ok(validateSnapshot({subscription,days},now,true));
  assert.equal(validateSnapshot({subscription,days:[reminder(now+91*86400000)]},now,true),null);
  let state,alarm;
  const storage={ get:async()=>structuredClone(state),put:async(_,v)=>{state=structuredClone(v);},
    setAlarm:async at=>{alarm=at;}, getAlarm:async()=>alarm };
  const device=new ReviewDevice({storage,blockConcurrencyWhile:fn=>fn()},{});
  const send=(v,days)=>device.fetch(new Request('https://device.invalid/device?v='+v,
    {method:'PUT',body:JSON.stringify({subscription,days})}));
  await send(3,days);
  assert.equal(alarm,days[0].at);
  await send(2,[]);
  assert.equal(alarm,days[2].at);
  await send(3,[days[5]]);
  assert.equal(alarm,days[5].at);
  await send(3,[]);
  assert.deepEqual(state.days,[]);
});
