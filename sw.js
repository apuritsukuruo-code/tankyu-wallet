'use strict';

const scope = new URL(self.registration.scope);
const cachePrefix = 'visual-wallet:' + scope.pathname + ':';
const cacheName = cachePrefix + '2b0bf38a5b8427d3ea88';
const shellHashes = {"index.html":"4221fc2c3f0bd137b1660d1af210f2468246169cc883bf93f5e950438257491c","manifest.webmanifest":"508033b805aa45d38fdc57009c5b267ccd1c1e0cf943d925cbeaa9d58f99eaa5","releases.json":"413001349621923d0863c07ca8577829fa3470ea52c0fe8a7f737162bf2be585","wallet-releases.js":"ba0b856dbcff286d82f33d45c5df90e392c7c98cce94143595598231dbea4a0a","guide.js":"30b6892039512068ea43722f362075d84948aac64c271e4fae6f41376dea6df2","guide-illustrations.js":"040362119f5ab0619ee475bd12761adf53a57ad402a228d8383825e33f46b7f9","guide.css":"037ee281934a7851f565f067b4ad4607b60b29cdfb0589199aa68b6aaf084f7d","wallet-features.js":"881a08d7fcad3d13a81bb93f84d81f5aa4f94f9e01c33bf21929e666c5495c02","wallet-features.css":"2756a2a2f5a45a8833d69c8581d2b6d9d29e832c81f6751a5f37869c819c9a2e","wallet-quick.js":"0b90f5c2b1a290a4bac70079d1dc5c089e8b75120846c6208fc52aef3f1d0fa4","wallet-review.js":"82f5f89c51d0c00d0511cbc24f5fc5efa885e0cc4dc7641689e231acc13b7301","wallet-payment.js":"8097aa6c28d707ccc00b05468769b29296cf580f082a34c1407658dc1cfec0ab","wallet-categories.js":"cf775e0e7dbba651f884802a2a045de5465812ad8b8969a684ce023ff27991d1","tutorial.js":"62a4371e4394c5f312f1eee344b0ead482c2fa54781a01f88ff5d2fe30ca767c","tutorial.css":"f180bf5c807298e93fa211c14402858c2662dede2189ba3f67afa637c7da713c","pwa.js":"bca7487960caa36d1f77235f57c5eb0b8e83e66f6e3111703c9e5586327a5b95","pwa.css":"41c2b9915e621eb0e74d8125714afb321de958547ecb9964ef8e8006712b36d8","assets/guide/empty.png":"1e14cc8f2e916a0c597a9f1feb2b99d3b0427ba9506de31ccd1e926239d5b7cf","assets/guide/funds.png":"96d24f94754e3c778dd1d94ea47629f9ef481b747e911bb0c34892a1bd63d4bd","assets/guide/home.webp":"ba99535d7baf7b8a1b9e9572483fbf105ee695246ee20e44a7f6ef4038cc8f81","assets/guide/expense.webp":"844e8afe89b8690b6dc7071e3201579eeeb79055bb24d5d78d9dfc71166b8db5","assets/guide/balance.webp":"cfdbd2a60b94ee933b6399bfd28ce43496d3b87cdff0bd0d880fe7eaa5b29b1e","assets/guide/review.webp":"0ba41a1997b51e0635ce116dde698e21475d6946afc6749b63abba90b709b983","assets/icons/wallet-180.png":"b968a3c3e28353f2af8b4dacc9ac88516889e963df5f06ab16f2c0fbd609a081","assets/icons/wallet-192.png":"f0bf564d70635a7679136d53c5577760e40180577d58b23705c144deaf905c13","assets/icons/wallet-512.png":"e57e57ee69044c555267693943730912393e7275326d3a25c6c7a7188e2ba502","assets/icons/wallet-maskable.png":"e57e57ee69044c555267693943730912393e7275326d3a25c6c7a7188e2ba502"};
const shell = [
  'index.html', 'manifest.webmanifest', 'releases.json', 'wallet-releases.js', 'guide.js', 'guide-illustrations.js', 'guide.css', 'wallet-features.js',
  'wallet-features.css', 'wallet-quick.js', 'wallet-review.js', 'wallet-payment.js', 'wallet-categories.js', 'tutorial.js', 'tutorial.css', 'pwa.js', 'pwa.css',
  'assets/guide/empty.png', 'assets/guide/funds.png', 'assets/guide/home.webp', 'assets/guide/expense.webp',
  'assets/guide/balance.webp', 'assets/guide/review.webp',
  'assets/icons/wallet-180.png', 'assets/icons/wallet-192.png', 'assets/icons/wallet-512.png',
  'assets/icons/wallet-maskable.png',
].map(path => new URL(path, scope).href);

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    try {
      await cache.addAll(shell.map(url => new Request(url, { cache: 'reload' })));
      // 配信サーバーに新旧ファイルが混在する間は、更新を待機状態にしない。
      for (const [asset, expected] of Object.entries(shellHashes)) {
        const response = await cache.match(new URL(asset, scope).href);
        const digest = await crypto.subtle.digest('SHA-256', await response.arrayBuffer());
        const actual = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
        if (actual !== expected) throw new Error('Wallet release files do not match');
      }
    } catch (error) {
      await caches.delete(cacheName);
      throw error;
    }
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith(cachePrefix) && name !== cacheName) await caches.delete(name);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('message', event => {
  if (event.data === 'activate-wallet-update') event.waitUntil(self.skipWaiting());
  if (event.data === 'wallet-release-history' && event.ports[0]) {
    // このWorkerがインストール時に取得した履歴だけを返す。
    event.waitUntil((async () => {
      const cache = await caches.open(cacheName);
      const response = await cache.match(new URL('releases.json', scope).href);
      event.ports[0].postMessage(response ? await response.json() : null);
    })());
  }
});

self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== scope.origin) return;
  const isApp = request.mode === 'navigate' &&
    (url.pathname === scope.pathname || url.pathname === scope.pathname + 'index.html');
  const key = isApp ? shell[0] : url.href;
  if (!isApp && !shell.includes(key)) return;
  event.respondWith(caches.open(cacheName).then(async cache =>
    (await cache.match(key)) || fetch(request)));
});

self.addEventListener('push', event => {
  let kind;
  try { kind = event.data?.json()?.kind; } catch { return; }
  if (!['test', 'scheduled-test', 'review'].includes(kind)) return;
  const test = kind === 'test';
  event.waitUntil(self.registration.showNotification('Visual Wallet', {
    body: kind === 'scheduled-test' ? '3分後に予約したテスト通知です。' : test ? '振り返り通知のテストです。' : '昨日のお金の使い方を振り返ってみませんか？',
    icon: new URL('assets/icons/wallet-192.png', scope).href,
    tag: 'wallet-' + kind,
  }));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const target = new URL('./#pending-review', scope);
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of windows) {
      const url = new URL(client.url);
      if (url.origin === scope.origin && [scope.pathname, scope.pathname + 'index.html'].includes(url.pathname)) {
        await client.focus();
        client.postMessage('open-wallet-review');
        return;
      }
    }
    await self.clients.openWindow(target.href);
  })());
});
