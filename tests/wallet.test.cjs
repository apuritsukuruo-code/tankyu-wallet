const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = resolve(__dirname, '..');
const html = readFileSync(resolve(root, 'index.html'), 'utf8').replace(/\r\n?/g, '\n');
const scripts = [...html.matchAll(/^[ \t]*<script>(.*?)^<\/script>/gms)].map(match => match[1]);

function wallet() {
  const values = new Map();
  const context = vm.createContext({
    Blob, URL, Date, Event,
    document: { addEventListener() {}, dispatchEvent() {}, getElementById() { return null; } },
    localStorage: {
      getItem: key => values.get(key) ?? null,
      setItem: (key, value) => values.set(key, value),
      removeItem: key => values.delete(key),
    },
  });
  for (const script of scripts) vm.runInContext(script, context);
  vm.runInContext(readFileSync(resolve(root, 'wallet-features.js'), 'utf8'), context);
  return { context, values, run: code => vm.runInContext(code, context) };
}

test('CSP authorizes all inline scripts and styles without unsafe-inline', () => {
  const csp = html.match(/http-equiv="Content-Security-Policy"\s+content="([^"]+)"/)[1];
  assert.equal(scripts.length, 6);
  assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval/);
  const style = html.match(/<style>(.*?)<\/style>/s)[1];
  for (const [directive, sources] of [['script-src', scripts], ['style-src', [style]]]) {
    const policy = csp.split(';').find(part => part.trimStart().startsWith(directive));
    for (const source of sources) assert.ok(policy.includes(createHash('sha256').update(source).digest('base64')));
  }
});

for (const [mode, input, expected] of [['full', '', 700], ['partial', '４００', 400], ['none', '', 0]]) {
  test('rollover across unused months: ' + mode, () => {
    const { run } = wallet();
    const result = run(`
      const data = createDefaultData();
      const january = new Date(2026, 0, 31, 23, 59);
      const april = new Date(2026, 3, 1, 0, 1);
      const prior = ensurePeriod(data, january, 1000);
      const tx = createTransaction(prior.id, 300, CATEGORIES[0], 'メモ', january);
      tx.satisfaction = { status: 'answered', value: 3, answeredAt: january.toISOString(), needsReview: false };
      data.transactions.push(tx);
      const saved = JSON.stringify(tx);
      const result = prepareMonthlyBudget(data, april, 5000, { mode: '${mode}', amount: '${input}' });
      const current = getCurrentPeriod(data, april);
      const duplicate = prepareMonthlyBudget(data, april, 6000, { mode: 'full' });
      const backward = prepareMonthlyBudget(data, new Date(2026, 1, 1), 1, { mode: 'full' });
      JSON.stringify([result.ok, current.carryover, calcBalance(data, current.id),
        calcBalance(data, prior.id), saved === JSON.stringify(tx), duplicate.ok, backward.ok, data.periods.length]);
    `);
    assert.deepEqual(JSON.parse(result), [true, expected, 5000 + expected, 700, true, false, false, 2]);
  });
}

test('rollover requires a choice, validates amount and accepts no carry from a deficit', () => {
  const { run } = wallet();
  assert.equal(run(`
    const data = createDefaultData();
    const january = new Date(2026, 0, 15);
    const february = new Date(2026, 1, 1);
    const prior = ensurePeriod(data, january, 500);
    const invalid = [undefined, '501', '0', '-1', '1.5'].every(amount =>
      !prepareMonthlyBudget(data, february, 1000, { mode: amount === undefined ? undefined : 'partial', amount }).ok);
    data.transactions.push(createTransaction(prior.id, 501, CATEGORIES[0], '', january));
    invalid && prepareMonthlyBudget(data, february, 1000, {}).ok && getCurrentPeriod(data, february).carryover === 0;
  `), true);
});

test('CSV includes BOM, entry-local time and escaped memo, filters month and deleted items', () => {
  const { context, run } = wallet();
  context.memo = '買い物, "メモ"\n2行目';
  context.formula = ' \t＝1+2';
  const result = JSON.parse(run(`
    const first = new Date(2026, 0, 1, 9);
    const second = new Date(2026, 1, 1, 9);
    const data = createDefaultData();
    const jan = ensurePeriod(data, first, 1000);
    const feb = ensurePeriod(data, second, 1000);
    const a = createTransaction(jan.id, 100, CATEGORIES[0], memo, first);
    a.deletedAt = null;
    a.occurredAt = '2026-01-01T00:07:05.000Z';
    a.timezoneOffsetMinutes = -540;
    const b = createTransaction(feb.id, 200, CATEGORIES[1], formula, second);
    b.satisfaction = { status: 'answered', value: 2, answeredAt: second.toISOString(), needsReview: false };
    const deleted = createTransaction(feb.id, 200, CATEGORIES[1], '削除済みのメモ', second);
    deleted.deletedAt = second.toISOString();
    data.transactions.push(a, b, deleted);
    const before = JSON.stringify(data);
    const all = walletCsv(data, null);
    JSON.stringify([all, walletCsv(data, new Set([jan.id])), walletCsv(data, new Set()), before === JSON.stringify(data)]);
  `));
  const [all, january, empty, unchanged] = result;
  assert.equal(all.charCodeAt(0), 0xfeff);
  assert.match(all, /"2026-01-01","09:07:05","100"/);
  assert.ok(all.includes('"買い物, ""メモ""\n2行目","","未回答","","2026-01"'));
  assert.ok(all.includes('"\' \t＝1+2","どちらともいえない","回答済み"'));
  assert.doesNotMatch(all, /削除済みのメモ/);
  assert.doesNotMatch(january, /2026-02/);
  assert.equal(empty.split('\r\n').length, 2);
  assert.ok(unchanged);
});

test('legacy JSON import retains records and validates migrated data', () => {
  const { run } = wallet();
  assert.equal(run(`
    const date = new Date(2026, 0, 31);
    const data = createDefaultData();
    data.schemaVersion = 1;
    data.settings.monthlyBudget = 1000;
    const p = ensurePeriod(data, date, 1000);
    delete p.yearMonth;
    const tx = createTransaction(p.id, 20, CATEGORIES[0], '旧データ', date);
    tx.satisfaction = 'pending';
    data.transactions.push(tx);
    const restored = importDataJson(JSON.stringify(data));
    restored.ok && restored.data.schemaVersion === 2 && restored.data.periods[0].yearMonth === '2026-01' &&
      restored.data.transactions[0].satisfaction.status === 'pending' && restored.data.transactions[0].id === tx.id;
  `), true);
});

test('demo writes never touch any normal storage keys', () => {
  const { run, values } = wallet();
  const stored = run(`
    const original = createDefaultData();
    original.settings.monthlyBudget = 100;
    saveData(original);
    loadedPrimary;
  `);
  assert.equal(run(`
    demoMode = true;
    const demo = createWalletDemo(new Date(2026, 0, 1));
    const balance = calcBalance(demo, demo.periods[0].id);
    demo.transactions[0].deletedAt = new Date().toISOString();
    saveData(demo).ok && !deleteAppKeys().ok && balance === 6650;
  `), true);
  assert.deepEqual([...values], [['visualWallet.app.v1', stored]]);
});

test('a stale tab cannot overwrite a newer saved month', () => {
  const { run, values } = wallet();
  values.set('visualWallet.app.v1', 'newer snapshot');
  run('showStorageUpdateNotice = function () {}');
  assert.equal(run('saveData(createDefaultData()).ok'), false);
  assert.deepEqual([...values], [['visualWallet.app.v1', 'newer snapshot']]);
});

test('feedback only accepts Google Forms and removes prefilled query parameters', () => {
  const { run } = wallet();
  const source = run('getFeedbackUrl.toString()');
  const url = setting => vm.runInNewContext('(' + source + ')()', { URL, FEEDBACK_FORM_URL: setting });
  assert.equal(url(''), null);
  assert.equal(url('https://docs.google.com/document/d/test'), null);
  assert.equal(url('https://docs.google.com/forms/d/e/test/viewform?entry.1=example#fragment'),
    'https://docs.google.com/forms/d/e/test/viewform');
});

test('notification plans use local dates and send only one time per day', () => {
  const { context, run } = wallet();
  context.window = { addEventListener() {} };
  vm.runInContext(readFileSync(resolve(root, 'pwa.js'), 'utf8'), context);
  const result = JSON.parse(run(`
    const data = createDefaultData();
    const now = new Date(2026, 11, 10, 9);
    const period = ensurePeriod(data, now, 1000);
    const make = () => createTransaction(period.id, 1, CATEGORIES[0], '非公開', now);
    data.transactions = [make(), make(), make(), make()];
    data.transactions[0].deletedAt = now.toISOString();
    data.transactions[1].satisfaction = { status: 'answered', value: 3 };
    const expected = hour => [{ id: '2026-12-11', at: +new Date(2026, 11, 11, hour) }];
    const matches = (time, hour) =>
      JSON.stringify(planWalletReminders(data, time, now)) === JSON.stringify(expected(hour));
    const all = matches('20:00', 20) && matches('21:00', 21) && matches('01:00', 6);
    data.transactions[2].deletedAt = now.toISOString();
    data.transactions[3].satisfaction = { status: 'answered', value: 1 };
    JSON.stringify([all, planWalletReminders(data, '20:00', now), planWalletReminders(null, '20:00', now)]);
  `));
  assert.deepEqual(result, [true, [], []]);
});

test('the manifest and worker shell stay inside a GitHub Pages project', () => {
  const manifest = JSON.parse(readFileSync(resolve(root, 'manifest.webmanifest')));
  assert.equal(manifest.display, 'standalone');
  const project = new URL('https://example.github.io/tankyu-wallet/');
  for (const path of [manifest.scope, manifest.start_url, manifest.id]) assert.equal(new URL(path, project).href, project.href);
  for (const { src, sizes } of manifest.icons) {
    assert.ok(new URL(src, project).href.startsWith(project.href));
    const png = readFileSync(resolve(root, src));
    const [width, height] = sizes.split('x').map(Number);
    assert.equal(png.readUInt32BE(16), width);
    assert.equal(png.readUInt32BE(20), height);
  }
  const appleIcon = readFileSync(resolve(root, 'assets/icons/wallet-180.png'));
  assert.equal(appleIcon.readUInt32BE(16), 180);
  assert.equal(appleIcon.readUInt32BE(20), 180);
});

test('the worker uses generic messages and opens a pending-review route in project scope', async () => {
  const listeners = new Map();
  const sent = [];
  const opened = [];
  const self = {
    registration: {
      scope: 'https://example.github.io/tankyu-wallet/',
      showNotification(title, options) { sent.push({ title, ...options }); },
    },
    addEventListener(name, callback) { listeners.set(name, callback); },
    clients: {
      matchAll: async () => [],
      openWindow: async url => opened.push(url),
    },
  };
  vm.runInNewContext(readFileSync(resolve(root, 'sw.js'), 'utf8'), { self, URL });
  listeners.get('push')({ data: { json: () => ({ kind: 'review', memo: 'private' }) }, waitUntil() {} });
  listeners.get('push')({ data: { json: () => ({ kind: 'unknown' }) }, waitUntil() { assert.fail(); } });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].title, 'Visual Wallet');
  assert.equal(sent[0].body, '昨日のお金の使い方を振り返ってみませんか？');
  let navigation;
  listeners.get('notificationclick')({ notification: { close() {} }, waitUntil: promise => { navigation = promise; } });
  await navigation;
  assert.deepEqual(opened, ['https://example.github.io/tankyu-wallet/#pending-review']);
});

test('cache version changes with any shell asset and ignores its own generated value', () => {
  const { mkdtempSync, writeFileSync, rmSync } = require('node:fs');
  const { tmpdir } = require('node:os');
  const { versionedWorker } = require('../scripts/update-cache-version.cjs');
  const directory = mkdtempSync(resolve(tmpdir(), 'wallet-cache-'));
  try {
    const worker = resolve(directory, 'sw.js');
    const asset = resolve(directory, 'app.js');
    writeFileSync(worker, "const cacheName = cachePrefix + '1';\nconst shell = [\n  'app.js',\n].map(resolve);\n");
    writeFileSync(asset, 'first');
    const first = versionedWorker(directory);
    writeFileSync(worker, first.updated);
    assert.equal(versionedWorker(directory).updated, first.updated);
    writeFileSync(asset, 'second');
    const second = versionedWorker(directory);
    assert.notEqual(second.version, first.version);
    writeFileSync(worker, second.updated + '// worker change\n');
    assert.notEqual(versionedWorker(directory).version, second.version);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('the production push origin and VAPID public key agree across site and Worker configuration', () => {
  const { ECDH } = require('node:crypto');
  const frontend = readFileSync(resolve(root, 'pwa.js'), 'utf8');
  const worker = readFileSync(resolve(root, 'push-worker/wrangler.toml'), 'utf8');
  const publicKey = frontend.match(/^const WALLET_VAPID_KEY = '([\w-]+)';$/m)[1];
  const endpoint = new URL(frontend.match(/^const WALLET_PUSH_API = '([^']+)';$/m)[1]);
  const manifestDirective = html.match(/connect-src ([^;]+);/)[1].split(/\s+/);
  assert.equal(endpoint.protocol, 'https:');
  assert.ok(manifestDirective.includes(endpoint.origin));
  assert.equal(endpoint.hostname.split('.')[0], worker.match(/^name = "([^"]+)"$/m)[1]);
  assert.equal(publicKey, worker.match(/^VAPID_PUBLIC_KEY = "([\w-]+)"$/m)[1]);
  assert.doesNotMatch(worker, /^VAPID_(PRIVATE_KEY|SUBJECT)\s*=/m);
  const key = Buffer.from(publicKey, 'base64url');
  assert.equal(key.length, 65);
  assert.equal(key[0], 4);
  assert.doesNotThrow(() => ECDH.convertKey(key, 'prime256v1'));
});

test('old push subscriptions rotate in place and retry after connectivity or subscription failures', async () => {
  const { context, values, run } = wallet();
  context.window = { addEventListener() {} };
  context.navigator = { userAgent: 'test', onLine: false };
  context.Notification = {
    permission: 'granted',
    requestPermission: () => assert.fail('Rotation must not request permission'),
  };
  context.atob = atob;
  context.AbortSignal = AbortSignal;
  const preferences = JSON.stringify({ enabled: true, time: '21:15', token: 'f'.repeat(64), removePending: false });
  values.set('visualWallet.push.v1', preferences);
  const calls = [];
  const older = {
    options: { applicationServerKey: new Uint8Array(65).buffer },
    unsubscribe: async () => {
      calls.push('unsubscribe');
      if (!allowRemoval) return false;
      subscription = null;
      return true;
    },
  };
  let subscription = older;
  let allowRemoval = false;
  let failRegistration = true;
  let failUpload = true;
  context.reg = { active: true, pushManager: {
    getSubscription: async () => subscription,
    subscribe: async ({ applicationServerKey }) => {
      calls.push('subscribe');
      if (failRegistration) throw new Error('network unavailable');
      const fresh = {
        options: { applicationServerKey: applicationServerKey.buffer },
        toJSON: () => ({ endpoint: 'https://web.push.apple.com/new', keys: {} }),
        unsubscribe: () => assert.fail('Current subscriptions must be reused'),
      };
      subscription = fresh;
      return fresh;
    },
  } };
  context.fetch = async (url, request) => {
    assert.equal(url.pathname, '/device');
    assert.equal(request.headers.Authorization, 'Bearer ' + 'f'.repeat(64));
    assert.equal(JSON.parse(request.body).subscription.endpoint, 'https://web.push.apple.com/new');
    calls.push(request.method);
    if (failUpload) throw new Error('sync unavailable');
    return { ok: true };
  };
  vm.runInContext(readFileSync(resolve(root, 'pwa.js'), 'utf8'), context);
  run('walletWorker = Promise.resolve(reg)');
  await run('syncWalletPushOnce()');
  assert.deepEqual(calls, []);
  context.navigator.onLine = true;
  await assert.rejects(run('syncWalletPushOnce()'), /解除できません/);
  allowRemoval = true;
  await assert.rejects(run('syncWalletPushOnce()'), /network unavailable/);
  assert.equal(run('pushedSnapshot'), '');
  failRegistration = false;
  await assert.rejects(run('syncWalletPushOnce()'), /sync unavailable/);
  assert.equal(run('pushedSnapshot'), '');
  failUpload = false;
  await run('syncWalletPushOnce()');
  await run('syncWalletPushOnce()');
  assert.deepEqual(calls, ['unsubscribe', 'unsubscribe', 'subscribe', 'subscribe', 'PUT', 'PUT']);
  assert.equal(values.get('visualWallet.push.v1'), preferences);
});
