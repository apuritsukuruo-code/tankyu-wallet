// Run after wrangler deploy --dry-run --outdir .wrangler/check.
// Real workerd alarms, ephemeral SQLite, isolated transport and disposable keys.
import assert from 'node:assert/strict';
import { verifyPush } from './verify-request.mjs';
import { createECDH, randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { Miniflare, Response } from 'miniflare';
import webpush from 'web-push';

const origin = 'https://example.test';
const vapid = webpush.generateVAPIDKeys();
const receiver = createECDH('prime256v1');
receiver.generateKeys();
const subject = 'mailto:test@example.test';
const subscription = {
  endpoint: 'https://web.push.apple.com/mock',
  keys: { auth: randomBytes(16).toString('base64url'), p256dh: receiver.getPublicKey().toString('base64url') },
};
const attempts = [];
const mf = new Miniflare({
  modules: [
    { type: 'ESModule', path: 'entry.mjs', contents: `
      import worker from './.wrangler/check/worker.js';
      export { ReviewDevice } from './.wrangler/check/worker.js';
      export default { fetch(req, env) {
        return worker.fetch(req, { ...env, IP_LIMIT: { limit: () => ({ success: true }) } });
      } };
    ` },
    { type: 'ESModule', path: '.wrangler/check/worker.js' },
  ],
  compatibilityDate: '2026-01-20', compatibilityFlags: ['nodejs_compat'],
  durableObjects: { DEVICES: { className: 'ReviewDevice', useSQLite: true } },
  bindings: {
    ALLOWED_ORIGIN: origin, VAPID_PUBLIC_KEY: vapid.publicKey, VAPID_PRIVATE_KEY: vapid.privateKey,
    VAPID_SUBJECT: subject,
  },
  outboundService: async request => {
    const kind = await verifyPush(request, receiver, subscription, vapid, subject);
    const topic = request.headers.get('Topic');
    assert.equal(topic, {
      test: 'wallet-test',
      'scheduled-test': 'd2FsbGV0LXNjaGVkdWxlZC10ZXN0',
      review: 'd2FsbGV0LXBlbmRpbmctcmV2aWV3',
    }[kind]);
    attempts.push(kind);
    console.log('Verified encrypted POST', kind);
    const reject = kind === 'review' && attempts.filter(value => value === 'review').length === 1;
    return new Response(null, { status: reject ? 503 : 201 });
  },
});
const token = randomBytes(32).toString('hex');
async function call(path, days) {
  const response = await mf.dispatchFetch('https://example.test/' + path, {
    method: days ? 'PUT' : 'POST',
    headers: { Origin: origin, Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: days ? JSON.stringify({ subscription, days }) : undefined,
  });
  if (path === 'test') return assert.equal(response.status, 202);
  assert.equal(response.status, 200);
  return response.json();
}
try {
  const at = Date.now() + 6000;
  const days = [{ id: new Date(at).toISOString().slice(0, 10), at }];
  assert.equal((await call('device?v=2', days)).alarmAt, at);
  await call('test');
  const test = (await call('scheduled-test')).test;
  assert.equal((await call('scheduled-test')).test.at, test.at);
  assert.equal((await call('device?v=2', days)).test.at, test.at);
  await sleep(12000);
  const failed = await call('status');
  assert.equal(failed.days[0].status, 'failed');
  assert.equal(failed.days[0].delivery.httpStatus, 503);
  assert.equal(failed.days[0].retryAt, failed.alarmAt);
  assert.equal((await call('device?v=2', days)).alarmAt, failed.alarmAt);
  // No client activity until both alarms have elapsed.
  await sleep(test.at - Date.now() + 5000);
  const result = await call('status');
  assert.equal(result.last.status, 'accepted');
  assert.equal(result.test.status, 'accepted');
  assert.equal(result.test.delivery.httpStatus, 201);
  assert.equal(result.last.delivery.httpStatus, 201);
  assert.equal(result.last.delivery.topic, failed.days[0].delivery.topic);
  assert.notEqual(result.last.delivery.topic, result.test.delivery.topic);
  assert.deepEqual(attempts, ['test', 'review', 'review', 'scheduled-test']);
  console.log('Alarm check passed');
} finally {
  await mf.dispose();
}
