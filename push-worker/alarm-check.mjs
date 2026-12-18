// Run after wrangler deploy --dry-run --outdir .wrangler/check.
// Real workerd alarms, ephemeral SQLite, isolated transport and disposable keys.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { Miniflare, Response } from 'miniflare';
import webpush from 'web-push';

const origin = 'https://example.test';
const vapid = webpush.generateVAPIDKeys();
const subscription = {
  endpoint: 'https://web.push.apple.com/mock',
  keys: { auth: randomBytes(16).toString('base64url'), p256dh: webpush.generateVAPIDKeys().publicKey },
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
    VAPID_SUBJECT: 'mailto:test@example.test',
  },
  outboundService: request => {
    assert.equal(request.url, subscription.endpoint);
    attempts.push(request.headers.get('Topic'));
    return new Response(null, { status: attempts.length === 1 ? 503 : 201 });
  },
});
const token = randomBytes(32).toString('hex');
async function call(path, days) {
  const response = await mf.dispatchFetch('https://example.test/' + path, {
    method: days ? 'PUT' : 'POST',
    headers: { Origin: origin, Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: days ? JSON.stringify({ subscription, days }) : undefined,
  });
  assert.equal(response.status, 200);
  return response.json();
}
try {
  const at = Date.now() + 6000;
  const days = [{ id: new Date(at).toISOString().slice(0, 10), at }];
  assert.equal((await call('device?v=2', days)).alarmAt, at);
  const test = (await call('scheduled-test')).test;
  assert.equal((await call('scheduled-test')).test.at, test.at);
  assert.equal((await call('device?v=2', days)).test.at, test.at);
  await sleep(12000);
  const failed = await call('status');
  assert.equal(failed.days[0].status, 'failed');
  assert.equal(failed.days[0].retryAt, failed.alarmAt);
  assert.equal((await call('device?v=2', days)).alarmAt, failed.alarmAt);
  // No client activity until both alarms have elapsed.
  await sleep(test.at - Date.now() + 5000);
  const result = await call('status');
  assert.equal(result.last.status, 'accepted');
  assert.equal(result.test.status, 'accepted');
  assert.deepEqual(attempts, ['wallet-review', 'wallet-review', 'wallet-scheduled-test']);
  console.log('Alarm check passed');
} finally {
  await mf.dispose();
}
