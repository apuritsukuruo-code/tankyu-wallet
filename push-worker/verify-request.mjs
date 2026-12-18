// Test-only verifier. The receiver, VAPID key pair and subject are disposable fixtures.
import assert from 'node:assert/strict';
import { createPublicKey, verify } from 'node:crypto';
import ece from 'http_ece';

export async function verifyPush(request, receiver, subscription, vapid, subject) {
  const { headers } = request;
  assert.equal(request.method, 'POST');
  assert.equal(request.url, subscription.endpoint);
  assert.equal(headers.get('Content-Encoding'), 'aes128gcm');
  assert.equal(headers.get('Content-Type'), 'application/octet-stream');
  assert.equal(headers.get('Urgency'), 'normal');

  const auth = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/.exec(headers.get('Authorization'));
  assert.ok(auth, 'VAPID authorization format');
  const [, header, claims, signature, publicKey] = auth;
  assert.ok(publicKey === vapid.publicKey);
  const decode = part => JSON.parse(Buffer.from(part, 'base64url'));
  assert.equal(decode(header).alg, 'ES256');
  const { aud, exp, sub } = decode(claims);
  assert.equal(aud, new URL(request.url).origin);
  assert.ok(sub === subject);
  const now = Date.now() / 1000;
  assert.ok(Number.isInteger(exp) && exp > now && exp <= now + 86400);
  const point = Buffer.from(publicKey, 'base64url');
  const key = createPublicKey({
    format: 'jwk',
    key: {
      kty: 'EC', crv: 'P-256',
      x: point.subarray(1, 33).toString('base64url'), y: point.subarray(33).toString('base64url'),
    },
  });
  assert.ok(verify('sha256', Buffer.from(header + '.' + claims),
    { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url')));

  const data = Buffer.from(await request.arrayBuffer());
  assert.equal(Number(headers.get('Content-Length')), data.length);
  assert.ok(data.length <= 4096);
  const clear = ece.decrypt(data, { privateKey: receiver, authSecret: subscription.keys.auth });
  const { kind } = JSON.parse(clear);
  assert.ok(['test', 'scheduled-test', 'review'].includes(kind));
  assert.equal(clear.toString(), JSON.stringify({ kind }));
  assert.equal(headers.get('TTL'), kind === 'test' ? '60' : '600');
  return kind;
}
