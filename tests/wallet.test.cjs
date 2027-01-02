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
    Blob, URL, Date, Event, crypto: require('node:crypto').webcrypto,
    document: { addEventListener() {}, dispatchEvent() {}, getElementById() { return null; } },
    localStorage: {
      getItem: key => values.get(key) ?? null,
      setItem: (key, value) => values.set(key, value),
      removeItem: key => values.delete(key),
    },
  });
  for (const script of scripts) vm.runInContext(script, context);
  vm.runInContext(readFileSync(resolve(root, 'wallet-categories.js'), 'utf8'), context);
  vm.runInContext(readFileSync(resolve(root, 'wallet-payment.js'), 'utf8'), context);
  vm.runInContext(readFileSync(resolve(root, 'wallet-photos.js'), 'utf8'), context);
  vm.runInContext(readFileSync(resolve(root, 'wallet-decisions.js'), 'utf8'), context);
  vm.runInContext(readFileSync(resolve(root, 'wallet-dates.js'), 'utf8'), context);
  vm.runInContext(readFileSync(resolve(root, 'wallet-quick.js'), 'utf8'), context);
  vm.runInContext(readFileSync(resolve(root, 'wallet-review.js'), 'utf8'), context);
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
      const tx = createTransaction(prior.id, 300, 'essential', 'メモ', january);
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
    data.transactions.push(createTransaction(prior.id, 501, 'essential', '', january));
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
    const a = createTransaction(jan.id, 100, 'essential', memo, first);
    a.deletedAt = null;
    a.occurredAt = '2026-01-01T00:07:05.000Z';
    a.timezoneOffsetMinutes = -540;
    const b = createTransaction(feb.id, 200, 'fun', formula, second);
    b.satisfaction = { status: 'answered', value: 2, answeredAt: second.toISOString(), needsReview: false };
    const deleted = createTransaction(feb.id, 200, 'fun', '削除済みのメモ', second);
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
    const tx = createTransaction(p.id, 20, 'essential', '旧データ', date);
    tx.category = '生活に必要';
    delete tx.categoryId;
    delete data.categories;
    tx.satisfaction = 'pending';
    data.transactions.push(tx);
    const restored = importDataJson(JSON.stringify(data));
    restored.ok && restored.data.schemaVersion === 3 && restored.data.periods[0].yearMonth === '2026-01' &&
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
    const make = () => createTransaction(period.id, 1, 'essential', '非公開', now);
    data.transactions = [make(), make(), make(), make()];
    data.transactions[0].deletedAt = now.toISOString();
    data.transactions[1].satisfaction = { status: 'answered', value: 3 };
    const expected = hour => [{ id: '2026-12-11', at: +new Date(2026, 11, 11, hour) }];
    const matches = (time, hour) =>
      JSON.stringify(planWalletReminders(data, time, now)) === JSON.stringify(expected(hour));
    const all = matches('20:00', 20) && matches('21:00', 21) && matches('01:00', 1);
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
  assert.equal(sent[0].body, 'お金の使い方を振り返ってみませんか？');
  for (const kind of ['test', 'scheduled-test']) {
    listeners.get('push')({ data: { json: () => ({ kind }) }, waitUntil() {} });
  }
  assert.deepEqual(sent.map(item => item.tag), ['wallet-review', 'wallet-test', 'wallet-scheduled-test']);
  assert.match(sent[2].body, /予約/);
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

test('schema 2 migration preserves unknown categories and makes category totals match the full month', () => {
  const { run } = wallet();
  assert.equal(run(`
    const data = createDefaultData();
    const date = new Date(2026, 0, 10);
    data.settings.monthlyBudget = 1000;
    data.settings.reduceMotion = true;
    const period = ensurePeriod(data, date, 1000);
    period.carryover = 22;
    period.added = 50;
    const tx = createTransaction(period.id, 100, 'unused', '旧データ', date);
    tx.category = '旧カテゴリー';
    delete tx.categoryId;
    tx.satisfaction = { status: 'answered', value: 3, answeredAt: date.toISOString(), needsReview: false };
    data.transactions.push(tx);
    data.schemaVersion = 2;
    delete data.categories;
    const oldJson = JSON.stringify(data);
    const migrated = migrateData(data, date);
    const restored = importDataJson(oldJson);
    const review = aggregateReview(restored.data, period.id);
    const known = review.categories.find(bucket => bucket.category === '旧カテゴリー');
    const other = aggregateReview(restored.data, 'different-month');
    migrated.ok && JSON.stringify(data) === oldJson && restored.ok &&
      restored.data.settings.reduceMotion && calcBalance(restored.data, period.id) === 972 &&
      known.count === 1 && known.satisfaction.value3 === 1 && known.percentages.value3 === 100 &&
      review.total.amount === review.categories.reduce((n, bucket) => n + bucket.amount, 0) &&
      other.categories.length === 4 && other.categories.every(bucket => bucket.count === 0);
  `), true);
});

test('category IDs survive rename, hiding, restoration and reset; editing and deleting update all amount and satisfaction totals', () => {
  const { run } = wallet();
  assert.equal(run(`
    const date = new Date(2026, 0, 10);
    const data = createDefaultData();
    const period = ensurePeriod(data, date, 2000);
    data.settings.monthlyBudget = 2000;
    const add = changeWalletCategories(data, { action: 'add', name: '  <私の項目>  ' });
    data.categories = add.categories;
    const id = data.categories.at(-1).id;
    const change = (action, name) => {
      const result = changeWalletCategories(data, { action, id, name });
      if (!result.error) data.categories = result.categories;
      return !result.error;
    };
    if (changeWalletCategories(data, { action: 'add', name: '<私の項目>' }).error === undefined) throw Error('duplicate accepted');
    const zero = aggregateReview(data, period.id);
    if (zero.categories.at(-1).count !== 0 || zero.categories.at(-1).percentages.pending !== 0) throw Error('missing empty bucket');
    if (!walletCategoryButtons(data).includes('&lt;私の項目&gt;')) throw Error('unescaped category');
    change('up');
    if (aggregateReview(data, period.id).categories.at(-2).id !== id) throw Error('order not reflected');
    const tx = createTransaction(period.id, 500, id, 'メモ', date);
    tx.satisfaction = { status: 'answered', value: 3, answeredAt: date.toISOString(), needsReview: false };
    data.transactions.push(tx);
    change('rename', '新しい名前');
    change('delete');
    if (walletCategoryAllowed(data, id) || !walletCategoryAllowed(data, id, id) ||
        walletCategoryName(data, tx) !== '新しい名前' || !walletCsv(data, null).includes('新しい名前')) throw Error('wrong category link');
    const hidden = aggregateReview(data, period.id).categories.find(bucket => bucket.id === id);
    if (hidden.amount !== 500 || hidden.satisfaction.value3 !== 1) throw Error('hidden spending missing');
    change('restore');
    if (!walletCategoryAllowed(data, id)) throw Error('category not restored');
    change('reset');
    if (walletCategoryAllowed(data, id) || !data.categories.some(category => category.id === id)) throw Error('reset lost the category');
    const restored = importDataJson(exportDataJson(data));
    if (!restored.ok || restored.data.transactions[0].categoryId !== id) throw Error('backup lost category link');
    if (!saveTransactionEdit(data, tx.id, { amount: 500, categoryId: 'fun', memo: '' }, date.toISOString(), () => ({ok:true})).ok) throw Error('edit failed');
    const review = aggregateReview(data, period.id);
    const fun = review.categories.find(bucket => bucket.id === 'fun');
    data.transactions[0].deletedAt = date.toISOString();
    fun.amount === 500 && fun.satisfaction.pending === 1 && review.total.count === 1 &&
      !review.categories.some(bucket => bucket.id === id) && aggregateReview(data, period.id).total.count === 0;
  `), true);
});

test('category management requires at least one selectable entry', () => {
  const { run } = wallet();
  assert.equal(run(`
    const data = createDefaultData();
    data.categories = data.categories.slice(0, 1);
    !!changeWalletCategories(data, { action: 'hide', id: 'essential' }).error &&
      !!changeWalletCategories(data, { action: 'delete', id: 'essential' }).error;
  `), true);
});

test('adding funds validates the input and calculates from the selected period without overwriting data', () => {
  const { run } = wallet();
  assert.equal(run(`
    const data = createDefaultData();
    const date = new Date(2026, 0, 10);
    const period = ensurePeriod(data, date, 1000);
    period.carryover = 200;
    period.added = 50;
    data.transactions.push(createTransaction(period.id, 300, 'fun', '', date));
    const before = JSON.stringify(data);
    walletFundsAmount(data, period, '２５０').balance === 1200 &&
      ['', '-1', '1.5', '1000000'].every(value => !walletFundsAmount(data, period, value).ok) &&
      before === JSON.stringify(data);
  `), true);
});

test('custom category labels appear escaped in generated spending analysis', () => {
  const { run } = wallet();
  assert.equal(run(`
    const data = createDefaultData();
    const date = new Date(2026, 0, 10);
    const period = ensurePeriod(data, date, 1000);
    data.categories = changeWalletCategories(data, { action: 'add', name: '<本と文具>' }).categories;
    const custom = data.categories.at(-1).id;
    for (let i = 0; i < 6; i++) {
      const tx = createTransaction(period.id, 100, custom, '', date);
      tx.satisfaction = { status: 'answered', value: i < 3 ? 3 : 1, answeredAt: date.toISOString(), needsReview: false };
      data.transactions.push(tx);
    }
    const feedback = generateReviewFeedback(data, period.id);
    const markup = buildReviewFeedbackHtml(feedback);
    markup.includes('&lt;本と文具&gt;') && !markup.includes('<本と文具>');
  `), true);
});

test('update draft detection distinguishes saved category names from edits and an open funds dialog', () => {
  const { context, run } = wallet();
  context.window = { addEventListener() {} };
  const input = { value: '楽しみ', defaultValue: '楽しみ' };
  let dialog = null;
  context.document.querySelectorAll = () => [input];
  context.document.querySelector = selector => selector.includes('#add-funds-dialog[open]') ? dialog : null;
  vm.runInContext(readFileSync(resolve(root, 'pwa.js'), 'utf8'), context);
  assert.equal(run('hasWalletDraft()'), false);
  input.value = '';
  assert.equal(run('hasWalletDraft()'), true);
  input.value = input.defaultValue;
  dialog = {};
  assert.equal(run('hasWalletDraft()'), true);
});

test('feedback guide uses the configured form state and shows instructions for all four steps', () => {
  const { context, run } = wallet();
  vm.runInContext(readFileSync(resolve(root, 'guide-illustrations.js'), 'utf8'), context);
  const result = JSON.parse(run(`
    const panel = {};
    renderFeedbackGuide(panel);
    const configured = panel.innerHTML;
    getFeedbackUrl = () => null;
    renderFeedbackGuide(panel);
    JSON.stringify([configured, panel.innerHTML]);
  `));
  assert.equal((result[0].match(/STEP [1-4]/g) || []).length, 4);
  assert.match(result[0], /Googleフォームを開く/);
  assert.match(result[1], /フォームは準備中/);
  assert.doesNotMatch(result[1], /class="guide-target ">送信/);
});

test('install illustrations use the device layout and the actual application icon', () => {
  const { context, run } = wallet();
  context.navigator = { userAgent: 'iPhone', platform: 'iPhone' };
  context.window = { addEventListener() {} };
  vm.runInContext(readFileSync(resolve(root, 'pwa.js'), 'utf8'), context);
  vm.runInContext(readFileSync(resolve(root, 'guide-illustrations.js'), 'utf8'), context);
  assert.equal(run('walletInstallSteps().length'), 5);
  assert.match(run('walletInstallSteps()[0][1]'), /下部/);
  assert.match(run('walletInstallSteps()[0][2]'), /guide-share-icon/);
  assert.match(run('walletInstallSteps()[2][1]'), /表示を増やす/);
  assert.match(run('walletInstallSteps()[3][2]'), /wallet-180\.png/);
  context.navigator = { userAgent: 'iPad', platform: 'iPad' };
  assert.match(run('walletInstallSteps()[0][1]'), /上部/);
  context.navigator = { userAgent: 'Android', platform: 'Linux' };
  assert.equal(run('walletInstallSteps().length'), 3);
});

test('release notes match APP_VERSION and include each skipped version in descending order', () => {
  const { context, run } = wallet();
  context.history = JSON.parse(readFileSync(resolve(root, 'releases.json'), 'utf8'));
  vm.runInContext(readFileSync(resolve(root, 'wallet-releases.js'), 'utf8'), context);
  assert.equal(run('validWalletReleaseHistory(history) && history[0].version === APP_VERSION'), true);
  assert.deepEqual(JSON.parse(run("JSON.stringify(walletReleasesSince(history, '1.1.0').map(item => item.version))")),
    ['1.10.0', '1.9.0', '1.8.1', '1.8.0', '1.7.0', '1.6.0', '1.5.2', '1.5.1', '1.5.0', '1.4.2', '1.4.1', '1.4.0', '1.3.1', '1.3.0', '1.2.0']);
  assert.equal(run("walletReleasesSince(history, '1.10.0').length"), 0);
  assert.equal(run('validWalletReleaseHistory([...history].reverse())'), false);
  assert.equal(run(`
    renderWalletReleaseEntry({ ...history[0], features: ['<img src=x>'] }, true)
      .includes('&lt;img src=x&gt;')
  `), true);
});

test('a waiting worker serves its own release notes and rejects mixed release files', async () => {
  const handlers = new Map();
  const deleted = [];
  const match = [];
  const scope = 'https://example.github.io/tankyu-wallet/';
  const history = JSON.parse(readFileSync(resolve(root, 'releases.json'), 'utf8'));
  const cache = {
    addAll: async () => {},
    match: async url => {
      match.push(url);
      if (url.endsWith('releases.json')) return Response.json(history);
      return new Response('Content from a different release');
    },
  };
  const self = {
    registration: { scope },
    addEventListener(name, listener) { handlers.set(name, listener); },
  };
  const caches = {
    open: async name => {
      assert.match(name, /^visual-wallet:\/tankyu-wallet\/:/);
      return cache;
    },
    delete: async name => deleted.push(name),
  };
  vm.runInNewContext(readFileSync(resolve(root, 'sw.js'), 'utf8'),
    { self, caches, URL, Request, crypto: require('node:crypto').webcrypto });
  let pending;
  let sent;
  const waitUntil = promise => { pending = promise; };
  handlers.get('message')({ data: 'wallet-release-history', ports: [{ postMessage: value => { sent = value; } }], waitUntil });
  await pending;
  assert.deepEqual(sent, history);
  assert.deepEqual(match, [scope + 'releases.json']);
  handlers.get('install')({ waitUntil });
  await assert.rejects(pending, /release files do not match/);
  assert.equal(deleted.length, 1);
});

test('JST reservations survive 10–15 minute resync, including year rollover and configured early hours', t => {
  const previous = process.env.TZ;
  process.env.TZ = 'Asia/Tokyo';
  t.after(() => { if (previous === undefined) delete process.env.TZ; else process.env.TZ = previous; });
  const { context, run } = wallet();
  context.window = { addEventListener() {} };
  vm.runInContext(readFileSync(resolve(root, 'pwa.js'), 'utf8'), context);
  const plan = (date, time, now) => {
    Object.assign(context, { date, time, now });
    return JSON.parse(run(`(() => {
      const counts = new Map();
      const make = () => createTransaction('p', 100, 'fun', '', new Date(date));
      const data = { transactions: [make(), make(), make(), make()] };
      data.transactions[0].deletedAt = now;
      data.transactions[1].satisfaction = { status: 'answered', value: 3 };
      const days = planWalletReminders(data, time, new Date(now), counts);
      return JSON.stringify([days, [...counts.values()]]);
    })()`));
  };
  const date = '2026-12-14T14:59:00Z';
  const due = Date.parse('2026-12-15T11:00:00Z');
  for (const minutes of [-1, 10, 12, 15]) {
    assert.deepEqual(plan(date, '20:00', due + minutes * 60000),
      [[{ id: '2026-12-15', at: due }], [2]]);
  }
  assert.deepEqual(plan(date, '20:00', due + 900001), [[], []]);
  assert.deepEqual(plan('2026-12-31T14:59:00Z', '00:01', '2026-12-31T15:00:00Z'),
    [[{ id: '2027-01-01', at: Date.parse('2026-12-31T15:01:00Z') }], [2]]);
  assert.deepEqual(plan(date, '23:55', '2026-12-15T15:08:00Z'),
    [[{ id: '2026-12-15', at: Date.parse('2026-12-15T14:55:00Z') }], [2]]);
});

test('zero on first visit does not create or save a period, and spent zero stays funded', () => {
  const { run, values } = wallet();
  const screens = JSON.parse(run(`
    const data = createDefaultData();
    let markup;
    renderScreen = html => { markup = html; };
    document.querySelectorAll = () => [];
    document.querySelector = () => null;
    renderHomeScreen(data, null);
    const first = markup;
    const untouched = getCurrentPeriod(data) === null && calcBalance(data) === 0 &&
      validateImportData(data).ok && data.settings.monthlyBudget === null;
    const now = new Date();
    prepareMonthlyBudget(data, now, 1000, {});
    const p = getCurrentPeriod(data);
    data.transactions.push(createTransaction(p.id, 1000, 'fun', '', now));
    renderHomeScreen(data, null);
    JSON.stringify([first, markup, untouched, calcBalance(data), validateImportData(data).ok]);
  `));
  assert.match(screens[0], /財布にお金を入れる/);
  assert.doesNotMatch(screens[0], /setup-form/);
  assert.match(screens[1], /使い切りました/);
  assert.doesNotMatch(screens[1], /財布にお金を入れる/);
  assert.deepEqual(screens.slice(2), [true, 0, true]);
  assert.equal(values.size, 0);
});

test('an unfunded wallet with custom categories survives save, reload and first deposit', () => {
  const { run } = wallet();
  assert.equal(run(`
    const data = createDefaultData();
    data.categories[1].name = '趣味';
    data.settings.reduceMotion = true;
    const saved = saveData(data);
    const restored = loadData().data;
    const now = new Date();
    const result = prepareMonthlyBudget(restored, now, validateAmount('１，０００').value, {});
    saved.ok && result.ok && validateImportData(restored).ok && restored.settings.reduceMotion &&
      restored.categories[1].name === '趣味' && calcBalance(restored) === 1000 &&
      getCurrentPeriod(restored).added === 0 && restored.periods.length === 1;
  `), true);
});

test('undo rechecks the original month after editing and never persists an overdraft', () => {
  const { run } = wallet();
  assert.equal(run(`
    const d = createDefaultData(), date = new Date(2025, 2, 1);
    const month = ensurePeriod(d, date, 1000);
    ensurePeriod(d, new Date(2025, 3, 1), 5000);
    const a = createTransaction(month.id, 400, 'fun', '', date);
    const b = createTransaction(month.id, 500, 'fun', '', date);
    b.deletedAt = date.toISOString();
    d.transactions.push(a, b);
    const undo = { type:'delete', txId:b.id };
    let writes = 0;
    const persist = () => { writes++; return {ok:true}; };
    saveTransactionEdit(d, a.id, {amount:900,categoryId:'fun',memo:''}, date.toISOString(), persist);
    const before = JSON.stringify(d);
    !saveWalletUndo(d, undo, persist).ok && JSON.stringify(d) === before &&
      writes === 1 && calcBalance(d, month.id) === 100;
  `), true);
});

test('failed undo is atomic, exact-balance undo works once, spend undo still works', () => {
  const { run } = wallet();
  assert.equal(run(`
    const d = createDefaultData(), now = new Date();
    const p = ensurePeriod(d, now, 500);
    const tx = createTransaction(p.id, 500, 'fun', '', now);
    tx.deletedAt = now.toISOString();
    d.transactions.push(tx);
    const action = {type:'delete',txId:tx.id}, before = JSON.stringify(d);
    !saveWalletUndo(d, action, () => ({ok:false})).ok && JSON.stringify(d) === before &&
      saveWalletUndo(d, action).ok && calcBalance(d) === 0 &&
      !saveWalletUndo(d, action).ok && saveWalletUndo(d, {...action,type:'spend'}).ok &&
      calcBalance(d) === 500;
  `), true);
});

test('month details escape labels and memos, separate unanswered expenses and exclude deleted or older records', () => {
  const { run } = wallet();
  const result = JSON.parse(run(`
    const data = createDefaultData();
    const first = new Date(2026, 0, 2), second = new Date(2026, 1, 2);
    const p1 = ensurePeriod(data, first, 5000), p2 = ensurePeriod(data, second, 5000);
    data.categories.find(item => item.id === 'fun').name = '<趣味>';
    for (const [memo, value] of [['<book>',3], ['not-satisfied',1], ['undecided',2],
                                ['pending-item',null], ['deleted-item',3], ['previous-item',1]]) {
      const old = memo === 'previous-item';
      const tx = createTransaction(old ? p1.id : p2.id, 100, 'fun', memo, old ? first : second);
      if (value) tx.satisfaction = { status: 'answered', value, answeredAt: second.toISOString(), needsReview: false };
      if (memo === 'deleted-item') tx.deletedAt = second.toISOString();
      data.transactions.push(tx);
    }
    const before = JSON.stringify(data);
    const summary = aggregateReview(data, p2.id);
    const markup = buildReviewSummaryHtml(summary, generateReviewFeedback(data, p2.id), data);
    JSON.stringify({ markup, unchanged: before === JSON.stringify(data) });
  `));
  assert.ok(result.unchanged);
  assert.match(result.markup, /全4件のうち3件に回答/);
  assert.match(result.markup, /&lt;趣味&gt;/);
  assert.match(result.markup, /満足した支出.*&lt;book&gt;.*満足度の低かった支出.*not-satisfied/s);
  assert.match(result.markup, /どちらともいえない支出.*undecided/s);
  assert.doesNotMatch(result.markup, /<趣味>|<book>|pending-item|deleted-item|previous-item/);
});

test('payment examples conserve value, prefer exact tender and preserve unspent pieces', () => {
  const { run } = wallet();
  for (const [before, amount, tender, change] of [
    [1,1,1,0], [100,35,100,65], [500,500,500,0], [650,150,150,0], [1000,350,1000,650],
    [5000,1200,5000,3800], [10000,1,10000,9999], [11650,150,150,0],
    [30000,12345,20000,7655], [999999,123456,123456,0],
  ]) {
    const plan = JSON.parse(run(`JSON.stringify(planPayment(${before}, ${amount}))`));
    const total = cash => Object.entries(cash).reduce((s,[d,n]) => s+d*n,0);
    assert.equal(total(plan.paid), tender);
    assert.equal(total(plan.change), change);
    assert.equal(total(plan.result), before-amount);
    if (before === 11650) assert.deepEqual(plan.result, {10000:1,1000:1,500:1});
    if (before === 5000) assert.deepEqual(plan.change, {1000:3,500:1,100:3});
  }
  assert.equal(run('planPayment(100,101)'), null);
  assert.equal(run('planPayment(100,0)'), null);
  assert.equal(run('planPayment(100,1,{1:1})'), null);
  assert.equal(run('JSON.stringify(planPayment(10,5,{5:1,1:5}).paid)'), '{"5":1}');
  assert.equal(run(`(() => {
    const period = {};
    preparePayment(period,1004,499,505);
    const next = preparePayment(period,505,5,500);
    return next.paid[1] === 5 && next.result[500] === 1 && cashValue(next.change) === 0;
  })()`), true);
});

test('random inventory against exact subset costs and 10,000 high balance payments', () => {
  const { run } = wallet();
  assert.equal(run(`(() => {
    let seed = 91;
    function random(n) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed % n;
    }
    for (let i=0; i<300; i++) {
      const stock = {1:random(12),5:random(5),10:random(8),50:random(5),100:1+random(4)};
      const before = cashValue(stock), amount = 1+random(before);
      const cost = Array(before+1).fill(Infinity);
      cost[0] = 0;
      for (const [unit,count] of Object.entries(stock)) {
        for (let j=0; j<count; j++) {
          for (let k=before; k>=unit; k--) cost[k] = Math.min(cost[k], cost[k-unit]+1);
        }
      }
      const minimum = cost.findIndex((c,k) => k>=amount && Number.isFinite(c));
      const plan = planPayment(before,amount,stock);
      if (cashValue(plan.paid) !== minimum ||
          Object.values(plan.paid).reduce((a,b) => a+b,0) !== cost[minimum]) return false;
    }
    for (let i=0; i<10000; i++) {
      const before = 1 + random(999999999), amount = 1 + random(before);
      const plan = planPayment(before,amount);
      if (cashValue(plan.result) !== before-amount || cashValue(plan.paid)-cashValue(plan.change) !== amount ||
          DENOMINATIONS.some(d => (plan.stock[d] || 0) < (plan.paid[d] || 0))) return false;
    }
    return true;
  })()`), true);
});

test('review buckets distinguish ratings, forgotten and pending, including empty months', () => {
  const { run } = wallet();
  run(`
    const state = createDefaultData(), date = new Date(2026, 11, 22);
    const p = ensurePeriod(state, date, 20000);
    function group(answers) {
      state.transactions = answers.map((a, i) => {
        const tx = createTransaction(p.id, 100 * (i+1), 'fun', '', date);
        if (a) tx.satisfaction = a === 'forgotten' ? {status: a} : {status: 'answered', value: a};
        return tx;
      });
      const summary = aggregateReview(state, p.id);
      const markup = buildReviewSummaryHtml(summary, generateReviewFeedback(state, p.id), state);
      return JSON.stringify({ ...summary, markup });
    }
  `);
  const group = answers => JSON.parse(run(`group(${JSON.stringify(answers)})`));
  for (const value of [1, 2, 3]) {
    const { total } = group(Array(5).fill(value));
    assert.equal(total.percentages['value' + value], 100);
    assert.equal(total.evaluated, 5);
  }
  for (const answers of [[], [null, null], ['forgotten','forgotten']]) {
    const { total, markup } = group(answers);
    assert.equal(total.evaluated, 0);
    assert.equal(total.percentages.value3, null);
    assert.equal(total.answered, answers.filter(Boolean).length);
    assert.doesNotMatch(markup, /NaN|Infinity|review-bar__fill/);
    if (answers.length) assert.match(markup, /評価データがありません/);
  }
  const result = group([3,3,3,3,2,2,1,1,'forgotten',null]);
  for (const bucket of [result.total, result.categories.find(b => b.id === 'fun')]) {
    assert.deepEqual([bucket.count,bucket.answered,bucket.evaluated,bucket.satisfaction.pending], [10,9,8,1]);
    assert.deepEqual([bucket.percentages.value3,bucket.percentages.value2,bucket.percentages.value1], [50,25,25]);
    assert.equal(bucket.forgottenAmount, 900);
    assert.equal(bucket.forgottenPercent, 11.1);
  }
  assert.match(result.markup, /評価できた8件の内訳/);
  assert.match(result.markup, /回答済み9件のうち11.1%/);
  assert.equal(run("generateReviewFeedback(state,p.id).answeredCount"),8);
});

test('forgotten answers survive JSON, CSV, category changes, reminder sync and subsequent corrections', () => {
  const { run, context } = wallet();
  context.window = { addEventListener() {} };
  vm.runInContext(readFileSync(resolve(root, 'pwa.js'), 'utf8'), context);
  assert.equal(run(`
    const now = new Date(2026, 11, 27, 12, 35), tomorrow = new Date(2026,11,28,7);
    const data = createDefaultData(), period = ensurePeriod(data, now, 1000);
    const tx = createTransaction(period.id, 900, 'fun', '秘密🍜', now);
    data.transactions.push(tx);
    const original = JSON.stringify(data);
    if (planWalletReminders(data,'20:00',now).length !== 1 ||
        saveReview(data, tx.id, 'forgotten', () => ({ok:false})).ok ||
        JSON.stringify(data) !== original) throw Error('rollback');
    if (!saveReview(data, tx.id, 'forgotten').ok) throw Error('save');
    const restored = importDataJson(exportDataJson(data));
    if (!restored.ok || getPendingReviews(restored.data,tomorrow).length ||
        planWalletReminders(restored.data,'20:00',now).length ||
        !walletCsv(data,null).includes('"覚えていない","回答済み"')) throw Error('restore');
    data.categories.find(c => c.id === 'fun').name = '新しい名前';
    data.categories.find(c => c.id === 'fun').hidden = true;
    const bucket = () => aggregateReview(data,period.id).categories.find(c => c.id === 'fun');
    if (bucket().category !== '新しい名前' || bucket().forgottenAmount !== 900) throw Error('category');
    for (const answer of [3,1,2,'forgotten']) {
      if (!saveReview(data,tx.id,answer).ok || calcBalance(data,period.id) !== 100) throw Error('balance');
      if (bucket().satisfaction[answer === 'forgotten' ? answer : 'value' + answer] !== 1) throw Error('count');
    }
    const edit = saveTransactionEdit(data, tx.id, {amount: 890, categoryId: 'essential', memo: '編集'}, now.toISOString());
    const updated = aggregateReview(data,period.id).categories.find(c => c.id === 'essential');
    if (!edit.ok || edit.satisfactionReset || updated.forgottenAmount !== 890 || bucket() !== undefined ||
        planWalletReminders(data, '20:00', now).length) throw Error('editing re-armed a forgotten reminder');
    const invalid = JSON.parse(JSON.stringify(data));
    invalid.transactions[0].satisfaction.value = 1;
    !validateImportData(invalid).ok && getPendingReviews(data,tomorrow).length === 0;
  `), true);
});

test('date labels distinguish calendar boundaries, entry time, missing time and edits', () => {
  const {run} = wallet();
  assert.equal(run(`
    const tx = {localDate:'2026-12-31', createdAt:'2026-12-31T14:30:00Z',
      occurredAt:'2026-12-31T14:30:00Z', updatedAt:'2027-01-01T00:00:00Z', timezoneOffsetMinutes:-540};
    reviewDate(tx,new Date(2027,0,1)) === '昨日・2026年12月31日（木）' &&
    reviewDate({localDate:'2026-02-28'},new Date(2026,2,2)) === '2日前・2月28日（土）' &&
    reviewTime(tx).label === '記録時刻' && reviewTime(tx).time === '23:30:00' &&
    reviewTime({...tx,occurredAt:'2026-12-31T12:00:00Z'}).label === '支出時刻' &&
    reviewTime({localDate:tx.localDate,occurredAt:tx.localDate,updatedAt:tx.updatedAt}) === null;
  `), true);
});

test('suggestions are bounded, deduplicated and scoped to live data; preserve memo text', () => {
  const {run} = wallet();
  const suggestions = JSON.parse(run(`
    const data = createDefaultData();
    for (const [memo,cat,day] of [['パン','fun',1],['パン','fun',2],['本','fun',3],
      ['雑誌','memory',5],['昼食','essential',6],['電車','essential',7],['削除','fun',8]]) {
      data.transactions.push(createTransaction('id', 20, cat, memo, new Date(2026,11,day)));
    }
    data.transactions.at(-1).deletedAt = new Date().toISOString();
    if (validateTransaction('50','fun','  おやつ  ',100,data).memo !== '  おやつ  ') throw Error('memo modified');
    JSON.stringify(reviewMemoSuggestions(data, 'fun'));
  `));
  assert.deepEqual(suggestions, ['パン','本','電車','昼食']);
});

test('quick choices use actual repeats, favor the last 30 days, rank prices, ignore stale categories and deletions', () => {
  const { run } = wallet();
  const result = run(`
    const data = createDefaultData(), now = new Date(2026,11,28,12);
    const period = ensurePeriod(data, now, 50000);
    function add(memo, amount, days, times, cat = 'fun', removed = false) {
      for (let i=0; i<times; i++) {
        const tx = createTransaction(period.id, amount, cat, memo, new Date(+now - days * 86400000 - i));
        if (removed) tx.deletedAt = now.toISOString();
        data.transactions.push(tx);
      }
    }
    add('初回',1,0,1);
    if (quickChoices(data,now).automatic.length) throw Error('single');
    add('古い',200,35,10);
    add('飲み物',150,3,4);
    add('飲み物',170,1,3);
    add('飲み物',150,2,2,'essential');
    add('昼食',500,1,2);
    add('非表示',10,2,20,'memory');
    data.categories.find(c=>c.id==='memory').hidden=true;
    add('不明',10,1,12,'missing');
    add('削除',20,2,20,'fun',true);
    add('',5,7,2);
    add('',10,6,2);
    const labels = () => quickChoices(data, now).automatic.map(t=>t.memo+t.amount);
    const order = labels();
    data.settings.entry = {favorites: [entryTemplate(data.transactions[11])],
      hidden: [{memo:'昼食',categoryId:'fun',amount:500}]};
    JSON.stringify([order, labels(), quickChoices(data,now).favorites.length,
      reviewMemoSuggestions(data,'essential','飲'),reviewMemoSuggestions(data,'fun','昼食は')])
  `);
  assert.deepEqual(JSON.parse(result), [
    ['飲み物150','昼食500','飲み物150','10','5','古い200'],
    ['飲み物150','10','5','古い200'], 1, ['飲み物'], []
  ]);
});

test('entry preferences round-trip with JSON without writing defaults to older wallets', () => {
  const { run } = wallet();
  assert.equal(run(`
    const d = createDefaultData();
    d.appVersion='1.8.0';
    const original = exportDataJson(d);
    const old = importDataJson(original);
    const item = {memo:'<b>お茶</b>🍵',categoryId:'fun',amount:999999};
    const next = {...entrySettings(d), favorites:[item], hidden:[{...item,amount:100}], amounts:false};
    if (!old.ok || !entrySettings(old.data).quick || d.settings.entry ||
        saveEntrySettings(d,next,()=>({ok:false})).ok || d.settings.entry) throw Error('legacy or rollback');
    if (!saveEntrySettings(d,next).ok) throw Error('save');
    const copy = importDataJson(exportDataJson(d));
    if (!copy.ok || JSON.stringify(entrySettings(copy.data)) !== JSON.stringify(next) ||
        quickHomeHtml(d, [item]).includes('<b>') || d.transactions.length || calcBalance(d)) throw Error('backup');
    [{quick:'no'}, {favorites:[item,item]}, {favorites:[{...item,amount:0}]},
     {hidden:[null]}, {hidden:[{...item,memo:'x'.repeat(61)}]}].every(entry =>
       !validateImportData({...d,settings:{...d.settings,entry}}).ok);
  `), true);
});

test('quick records are new pending transactions, undo removes just the selected reminder and totals', () => {
  const { run, context } = wallet();
  context.window = { addEventListener() {} };
  vm.runInContext(readFileSync(resolve(root,'pwa.js'),'utf8'),context);
  assert.equal(run(`
    appData=createDefaultData();
    const now = new Date(), period = ensurePeriod(appData,now,1000);
    activeMonth=getLocalYearMonth();
    const baseline=JSON.stringify(appData);
    if (recordWalletExpense('1,001','fun','').ok || recordWalletExpense('1','missing','').ok ||
        JSON.stringify(appData)!==baseline) throw Error('invalid');
    const first=recordWalletExpense('１５０','fun','飲み物').tx;
    const second=recordWalletExpense('150','fun','飲み物').tx;
    const reminders=()=>planWalletReminders(appData,'20:00',now);
    if (first.id===second.id || reminders().length!==1 || calcBalance(appData)!==700 ||
        second.satisfaction.status!=='pending' || quickChoices(appData).automatic.length!==1) throw Error('repeat');
    const undo=tx=>saveWalletUndo(appData,{type:'spend',txId:tx.id}).ok;
    if(!undo(second) || undo(second) || calcBalance(appData)!==850 || reminders().length!==1 ||
       quickChoices(appData).automatic.length || aggregateReview(appData,period.id).total.count!==1) throw Error('undo');
    undo(first) && !reminders().length && calcBalance(appData)===1000 && !aggregateReview(appData, period.id).total.count;
  `), true);
});

test('local purchase days survive travel, leap days, year end and 23/25 hour days', t => {
  const previous = process.env.TZ;
  t.after(() => { if (previous === undefined) delete process.env.TZ; else process.env.TZ = previous; });
  process.env.TZ = 'Asia/Tokyo';
  const { run } = wallet();
  run(`const now = new Date(2027,0,1,0,30);
    const ok = (day,time,openedOn) => validateExpenseWhen({day,time,openedOn},now).ok;
    const data = createDefaultData();
    ensurePeriod(data, now, 1000);
    function expense(day, time) {
      const tx = createTransaction('',100,'fun','',now);
      if (!dateTransaction(data,tx,{day,time},now).ok) throw Error('period');
      data.transactions.push(tx);
      return tx;
    }`);
  for (const day of ['2026-12-31','2026-12-29','2026-12-25','2026-11-30','2025-03-10','2024-02-29']) {
    assert.equal(run(`ok('${day}') && expenseReady(expense('${day}'),now)`), true);
  }
  assert.equal(run(`['2027-01-02','2026-02-29','2026-11-31','2024-13-01',''].every(d => !ok(d)) &&
    !ok('2027-01-01','00:31') && !ok('2026-12-31','24:00') && !ok('2026-12-31','17:') &&
    !ok('2026-12-31',null,'2026-12-31') && ok('2027-01-01','00:30')`), true);
  assert.equal(run(`const today = expense('2027-01-01','00:20');
    !expenseReady(today,now) && expenseReady(today,new Date(2027,0,2,0,0)) &&
    computeEligibleAt('2026-12-31')==='2026-12-31T15:00:00.000Z' &&
    expenseWeek('2027-01-01')==='2026-12-28' &&
    data.transactions[0].spentTime===null && reviewTime(data.transactions[0])===null &&
    !data.transactions[0].occurredAt && calcBalance(data,today.periodId)===900`), true);
  process.env.TZ='America/New_York';
  assert.equal(run(`const hours = (start, end) => (Date.parse(computeEligibleAt(end))-Date.parse(computeEligibleAt(start)))/3600000;
    hours('2026-03-07','2026-03-08')===23 && hours('2026-10-31','2026-11-01')===25 &&
    recordedStamp(today)==='2027-01-01 00:30:00' && expenseTime(today)==='00:20' &&
    !expenseReady(today,new Date(2027,0,1,23,59)) && expenseReady(today,new Date(2027,0,2))`),true);
});

test('new and legacy backups round trip without inferred purchase times, unstable ordering or duplicate months', () => {
  const { run } = wallet();
  assert.equal(run(`
    const data = createDefaultData(), now = new Date(2027,0,8,12);
    const p = ensurePeriod(data,now,6000);
    const old = createTransaction(p.id,50,'fun','旧',now);
    data.transactions.push(old);
    const prior = exportDataJson(data);
    const imported = importDataJson(prior);
    if (!imported.ok || expenseTime(imported.data.transactions[0]) ||
        JSON.stringify(old)!==JSON.stringify(imported.data.transactions[0])) throw Error('legacy');
    const dated = [null,'10:00','15:00',null].map((time,i) => {
      const tx = createTransaction('',100,'fun','',now);
      tx.id='row'+i;
      dateTransaction(data,tx,{day:'2024-02-29',time},now);
      data.transactions.push(tx);
      return tx;
    });
    dated[2].satisfaction = makeReviewAnswer('forgotten',now,'at-entry');
    const first = importDataJson(exportDataJson(data));
    if (!first.ok) throw Error(first.error);
    const second = importDataJson(exportDataJson(first.data));
    const sorted = [...second.data.transactions].sort(compareExpenseDate);
    const invalid = JSON.parse(JSON.stringify(data));
    invalid.transactions[2].spentTime='24:30';
    second.ok && !validateImportData(invalid).ok && second.data.periods.length===2 &&
      second.data.periods[1].opening===null && second.data.periods[1].historyOnly &&
      sorted.slice(1).map(t=>t.id).join()==='row2,row1,row3,row0' &&
      sorted[1].satisfaction.source==='at-entry' &&
      getPendingReviews(second.data,now).length===3 &&
      JSON.stringify(data.transactions)===JSON.stringify(second.data.transactions);
  `), true);
});

test('carry preview cascades across gaps, respects caps, added funds and legacy amounts, and commits atomically', () => {
  const { run }=wallet();
  run(`
    const data=createDefaultData();
    const jan=ensurePeriod(data,new Date(2026,0,1),10000);
    const purchase = (p,amount,m) => createTransaction(p.id,amount,'fun','',new Date(2026,m,1));
    data.transactions.push(purchase(jan,7000,0));
    prepareMonthlyBudget(data,new Date(2026,2,1),700,{mode:'full'});
    const march=data.periods[0];
    march.added=300;
    prepareMonthlyBudget(data,new Date(2026,3,1),800,{mode:'partial',amount:'3500'});
    const april=data.periods[0];
    data.periods.push({id:'archive',yearMonth:'2026-02',historyOnly:true,opening:null,added:0,carryover:0});
    const original=JSON.stringify(data);
    const extra=purchase(jan,1000,0);
    const candidate={...data,transactions:[...data.transactions,extra]};
    const success=()=>({ok:true}), approve=()=>true;
    const balances=()=>[jan,march,april].map(p=>calcBalance(data,p.id)).join();
  `);
  assert.equal(run(`const plan=planCarry(data,candidate);
    plan.changes.length===2 && plan.changes[0].includes('3,000円 → 2,000円') &&
    plan.changes[1].includes('3,500円 → 3,000円') &&
    commitExpense(data,candidate,success,()=>false).cancelled &&
    !commitExpense(data,candidate,()=>({ok:false}),approve).ok && JSON.stringify(data)===original`),true);
  assert.equal(run(`commitExpense(data,candidate,success,approve).ok && balances()==='2000,3000,3800' &&
    data.periods[1].added===300 && setExpenseDeleted(data,extra,true,success,approve).ok &&
    balances()==='3000,4000,4300' &&
    setExpenseDeleted(data,data.transactions.at(-1),false,success,approve).ok && balances()==='2000,3000,3800'`),true);
  assert.equal(run(`delete data.periods[1].carryMode;
    const removeOriginal={...data,transactions:data.transactions.slice(1)};
    planCarry(data,removeOriginal).periods[1].carryover===2000 &&
    !planCarry(data,{...data,transactions:[...data.transactions,purchase(march,2900,2),purchase(jan,500,0)]}).ok &&
    balances()==='2000,3000,3800'`), true);
});

test('moving answered dates across midnight preserves creation and requires consent to reopen', () => {
  const { run }=wallet();
  assert.equal(run(`
    const data=createDefaultData(), now=new Date(2027,0,3,20,5);
    const period=ensurePeriod(data,now,5000);
    const tx=createTransaction(period.id,500,'fun','',new Date(2027,0,2));
    tx.satisfaction=makeReviewAnswer('forgotten',new Date(2027,0,3,10),'next-day');
    data.transactions.push(tx);
    const original=JSON.stringify(data);
    const move=(day,allow,save=()=>({ok:true}))=>saveDatedEdit(data,data.transactions[0],
      {...tx,when:{day}},now,save,()=>allow);
    move('2027-01-03',false).cancelled &&
    !move('2027-01-03',true,()=>({ok:false})).ok && JSON.stringify(data)===original &&
    move('2027-01-03',true).ok && !getPendingReviews(data,now).length &&
    data.transactions[0].satisfaction.status==='pending' && move('2027-01-01',true).ok &&
    data.transactions[0].createdAt===tx.createdAt && data.transactions[0].updatedAt===now.toISOString() &&
    getPendingReviews(data,now).length===1;
  `),true);
});

test('backdated reminders choose the next local slot once, coalesce and disappear on answer or deletion', () => {
  const {context,run}=wallet();
  context.window={addEventListener(){}};
  vm.runInContext(readFileSync(resolve(root,'pwa.js'),'utf8'),context);
  run(`
    const data=createDefaultData(), now=new Date(2027,0,1,19,59);
    ensurePeriod(data,now,4000);
    function add(day,created) {
      const tx=createTransaction('',1,'fun','',created);
      dateTransaction(data,tx,{day},created);
      data.transactions.push(tx);
      return tx;
    }
    const first=add('2026-12-31',now), second=add('2024-02-29',now);
    const today=add('2027-01-01',now);
    const at=add('2026-12-30',new Date(2027,0,1,20,0));
    const after=add('2026-11-01',new Date(2027,0,1,20,1));
    const counts=new Map();
    const days=planWalletReminders(data,'20:00',new Date(2027,0,1,20,1),counts);
  `);
  assert.equal(run(`days.length===2 && counts.get('2027-01-01')===2 && counts.get('2027-01-02')===3 &&
    days[0].at===+new Date(2027,0,1,20) && days[1].at===+new Date(2027,0,2,20) &&
    planWalletReminders(data,'21:30',now)[0].at===+new Date(2027,0,1,21,30)`),true);
  assert.equal(run(`
    first.satisfaction=makeReviewAnswer('forgotten',now,'at-entry');
    second.satisfaction=makeReviewAnswer(2,now,'at-entry');
    const remaining=planWalletReminders(data,'20:00',now);
    today.deletedAt=at.deletedAt=after.deletedAt=now.toISOString();
    remaining.length===1 && remaining[0].id==='2027-01-02' && !planWalletReminders(data,'20:00',now).length;
  `),true);
});

test('offline missed slots defer once, without moving active reservations in the retry window', () => {
  const {context,run}=wallet();
  context.window={addEventListener(){}};
  vm.runInContext(readFileSync(resolve(root,'pwa.js'),'utf8'),context);
  assert.equal(run(`
    const now=new Date(2027,0,2,19,59), data=createDefaultData();
    const tx=createTransaction('',100,'fun','',now);
    dateTransaction(data,tx,{day:'2026-12-14'},now);
    data.transactions.push(tx);
    const slots=(date,offline=false)=>deviceReminderDays(data,'20:00',date,offline);
    const after=new Date(2027,0,2,20,1);
    slots(now,true)[0].id==='2027-01-02' && slots(after,true)[0].id==='2027-01-03' &&
      slots(new Date(2027,0,2,23))[0].id==='2027-01-03' &&
      slots(new Date(2027,0,3,20,12))[0].id==='2027-01-03' &&
      !slots(new Date(2027,0,4,10)).length &&
      slots(now)[0].id==='2027-01-02' && slots(now,true)[0].id==='2027-01-02' &&
      slots(after)[0].id==='2027-01-02'
  `),true);
});

test('real sync loop with mocked transport coalesces saves, cancels obsolete reservations and ignores disabled pushes', async () => {
  const {context,run,values}=wallet();
  const calls=[];
  let release;
  const gate=new Promise(resolve=>{release=resolve;});
  let next;
  const started=new Promise(resolve=>{next=resolve;});
  Object.assign(context,{
    window:{ addEventListener(){} }, navigator:{userAgent:'test',onLine:false}, Notification:{permission:'granted'},
    atob,AbortSignal,reg:{active:true,pushManager:{getSubscription:async()=>({
      toJSON:()=>({endpoint:'https://push.example.test/sub',keys:{}})
    })}},
    fetch:async(url,request)=>{
      calls.push(JSON.parse(request.body));
      next();
      await gate;
      return {ok:true};
    },
  });
  vm.runInContext(readFileSync(resolve(root,'pwa.js'),'utf8'),context);
  const prefs={time:'20:00',token:'f'.repeat(64),enabled:false,removePending:false};
  const key='visualWallet.push.v1';
  values.set(key,JSON.stringify(prefs));
  run(`walletWorker=Promise.resolve(reg);
    appData=createDefaultData();
    const now=new Date();
    ensurePeriod(appData,now,4000);
    const tx=recordWalletExpense('150','fun','非公開',{day:dayBefore(now)},true).tx;`);
  await run('syncWalletPush()');
  values.set(key,JSON.stringify({...prefs,enabled:true}));
  await run('syncWalletPush()');
  assert.equal(calls.length,0);
  context.navigator.onLine=true;
  const pending=run('syncWalletPush()');
  await started;
  run(`for(let i=0;i<10;i++) {
    recordWalletExpense('10','fun','非公開',{day:dayBefore(now)},true);
    syncWalletPush();
  }
  for(const row of [...appData.transactions]) saveReview(appData,row.id,'forgotten');
  syncWalletPush();`);
  release();
  await pending;
  assert.deepEqual(calls.map(c=>c.days.length),[1,0]);
  assert.deepEqual(Object.keys(calls[0].days[0]).sort(),['at','id']);
  assert.ok(!JSON.stringify(calls).includes('非公開'));
});

test('decision dates: local intervals, precedence, legacy and immutable schedules',()=>{
  const {run,context}=wallet();
  context.window={addEventListener(){}};
  vm.runInContext(readFileSync(resolve(root,'pwa.js'),'utf8'),context);
  assert.ok(run(`
    const data=createDefaultData(), now=new Date(2027,0,1,12);
    const p=ensurePeriod(data,now,10000), cat=data.categories[0];
    if(reviewInterval(data,cat.id)!==3) throw Error('new default');
    delete data.settings.reviewDays;
    if(reviewInterval(data,cat.id)!==1) throw Error('legacy');
    cat.reviewDays=7;
    if(reviewInterval(data,cat.id)!==7||reviewInterval(data,cat.id,0)!==0) throw Error('override');
    for (const days of [1,3,5,7,14,30,0,3]) {
      const tx=createTransaction(p.id,100,cat.id,'',now);
      dateTransaction(data,tx,{day:'2027-01-01',days},now);
      data.transactions.push(tx);
    }
    cat.reviewDays=0;
    data.settings.reviewDays=5;
    const plans=planWalletReminders(data,'20:00',now);
    plans.length===6 && plans[1].at===+new Date(2027,0,4,20) &&
      plans[5].id==='2027-01-31' && getPendingReviews(data,new Date(2027,0,4)).length===3 &&
      calendarPlus('2026-12-30',3)==='2027-01-02' && calendarPlus('2024-02-28',1)==='2024-02-29'
  `));
});

test('all nine pairs, independent optional scores and legacy status survive backups and corrections',()=>{
  const {run}=wallet();
  assert.ok(run(`
    const data=createDefaultData(),now=new Date(2027,0,10,10);
    const p=ensurePeriod(data,now,10000);
    const add=()=>{
      const t=createTransaction(p.id,100,'fun','商品',new Date(2027,0,7,9));
      dateTransaction(data,t,{day:'2027-01-07',days:3},now);
      return t;
    };
    for(const rating of [3,2,1]) for(const value of definite) {
      data.transactions.push(withDecision(add(),{rating,value,reasons:[reasons[0],reasons[1]],note:'補足'},now));
    }
    const analysis=decisionAnalysis(data.transactions);
    if(analysis.paired!==9 || Object.values(analysis.pairs).some(x=>x.count!==1||x.amount!==100)) throw Error('pairs');
    const first=data.transactions[0];
    if(analysis.byDay.get(3).count!==9||first.memo!=='商品'||first.decision.note!=='補足') throw Error('notes');
    const legacy=add();
    legacy.satisfaction=makeReviewAnswer(1,now,'next-day');
    const excluded=add();
    dateTransaction(data,excluded,{day:'2027-01-01',days:0},now);
    data.transactions.push(legacy,excluded,withDecision(add(),{value:'skip'},now),
      withDecision(add(),{value:'unsure'},now),withDecision(add(),{value:'forgotten'},now),add());
    const backup=importDataJson(exportDataJson(data));
    if(!backup.ok) throw Error(backup.error);
    const loaded=importDataJson(exportDataJson(backup.data)).data;
    const total=aggregateReview(loaded,p.id).total;
    if(total.count!==15 || total.evaluated!==10 || total.answered!==13 ||
       total.decisions.pending.count!==1 || total.decisions.legacy.count!==1 ||
       total.decisions.skip.amount!==400 || total.decisions.excluded.count!==1 ||
       total.decisions.forgotten.amount!==100 || total.decisions.unsure.count!==1 ||
       getPendingReviews(loaded,now).length!==1) throw Error('mixed totals');
    const id=first.id, corrected=new Date(2027,0,14);
    if(!saveDecision(loaded,id,{value:'skip',source:'correction'},corrected).ok) throw Error('correction');
    const pairs=decisionAnalysis(loaded.transactions).pairs;
    pairs['3skip'].count===2 && pairs['3same'].count===0 &&
    loaded.transactions[0].decision.history.length===2 && loaded.transactions[0].decision.history[0].value==='same' &&
    decisionAnalysis(loaded.transactions).byDay.get(3).same===3 &&
    calcBalance(loaded,p.id)===8500 && decisionState(legacy)==='legacy' &&
    !scheduledReview(excluded) && !scheduledReview(legacy)
  `));
});

test('defer, reschedule, opt out and early manual review preserve history and protect a failed save',()=>{
  const {context,run}=wallet();
  context.window={addEventListener(){}};
  vm.runInContext(readFileSync(resolve(root,'pwa.js'),'utf8'),context);
  assert.ok(run(`
    const data=createDefaultData();
    const p=ensurePeriod(data,new Date(2027,0,1),4000);
    const tx=createTransaction(p.id,150,'essential','',new Date(2027,0,1));
    dateTransaction(data,tx,{day:'2027-01-01',days:3},new Date(2027,0,1));
    data.transactions.push(tx);
    const jan4=new Date(2027,0,4,12);
    const until=recheckDate('7','',jan4);
    const plan=now=>planWalletReminders(data,'20:00',now);
    const answer=(next,time)=>saveDecision(data,tx.id,{value:'unsure',next,source:'retry'},time).ok;
    if(plan(jan4)[0].id!=='2027-01-04'||until!=='2027-01-11'||
      !answer(until,jan4)||getPendingReviews(data,jan4).length||plan(jan4)[0].at!==+new Date(2027,0,11,20)||
      getPendingReviews(data,new Date(2027,0,11)).length!==1) throw Error('postpone');
    if(!answer('2027-01-25',new Date(2027,0,11)) || plan(new Date(2027,0,11))[0].id!=='2027-01-25') throw Error('repeat');
    const before=JSON.stringify(data);
    if(saveDecision(data,tx.id,{value:'same'},jan4,()=>({ok:false})).ok || JSON.stringify(data)!==before) throw Error('rollback');
    answer(null,new Date(2027,0,12)) && !plan(new Date(2027,0,12)).length &&
    !getPendingReviews(data,new Date(2027,1,1)).length &&
    saveDecision(data,tx.id,{value:'same',rating:1},new Date(2027,0,13)).ok &&
    data.transactions[0].decision.postponements===2 && data.transactions[0].decision.history.length===4 &&
    data.transactions[0].decision.history[0].next===until && !plan(new Date(2027,0,13)).length &&
    recheckDate('custom','2027-01-04',jan4)===false && recheckDate('custom','2027-02-02',jan4)==='2027-02-02'
  `));
});

test('elapsed analysis uses initial local day, counts nondecisions once and never invents scores',()=>{
  const {run}=wallet();
  assert.ok(run(`
    const data=createDefaultData(),jan=new Date(2027,0,1),p=ensurePeriod(data,jan,10000);
    const empty=aggregateReview(data,p.id).total;
    if(empty.evaluated || decisionAnalysis([]).paired || empty.percentages.value3!==null) throw Error('empty');
    for(const value of ['unsure','forgotten','pending']) {
      data.transactions=[1,3,5,7,14,30].map(day=>{
        const t=createTransaction(p.id,200,'fun','昼食',jan);
        dateTransaction(data,t,{day:'2027-01-01',days:1},jan);
        return value==='pending' ? t : withDecision(t,{value},new Date(2027,0,1+day));
      });
      const result=decisionAnalysis(data.transactions),summary=aggregateReview(data,p.id);
      if(result.paired || summary.total.evaluated || summary.total.decisions[value].count!==6 ||
        summary.categories.find(c=>c.id==='fun').decisions[value].amount!==1200) throw Error(value);
      if(value!=='pending' && (result.byDay.get(14)[value]!==2 || result.byDay.get(3).intervals.get(1)!==1 ||
        result.byDay.size!==5 || result.byDay.get(7).memos!==1)) throw Error('elapsed');
    }
    true;
  `));
});

test('backup validation protects initial response details, CSV distinguishes first and current decisions',()=>{
  const {run}=wallet();
  assert.ok(run(`
    const data=createDefaultData(), now=new Date(2027,0,10,10);
    const p=ensurePeriod(data,now,1000);
    const t=createTransaction(p.id,100,'fun','昼食',now);
    dateTransaction(data,t,{day:'2027-01-06',days:3},now);
    const first=withDecision(t,{value:'unsure',next:'2027-01-17',source:'at-entry'},now);
    const tx=withDecision(first,{value:'same',rating:1,source:'retry'},new Date(2027,0,17));
    data.transactions.push(tx);
    const csv=walletCsv(data,null);
    if (!csv.includes('"まだ判断できない","'+now.toISOString()+'","同じ選択をする"') ||
        !importDataJson(exportDataJson(data)).ok) throw Error('response export');
    tx.decision.history[0].interval='<b>invalid</b>';
    if (importDataJson(exportDataJson(data)).ok) throw Error('invalid interval');
    tx.decision.history[0].interval=3;
    tx.localDate=null;
    !validDecision(tx) && !importDataJson(exportDataJson(data)).ok
  `));
});
