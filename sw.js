'use strict';

const scope = new URL(self.registration.scope);
const cachePrefix = 'visual-wallet:' + scope.pathname + ':';
const cacheName = cachePrefix + 'f0fc2d4308e327e38b70';
const shellHashes = {"index.html":"97ee0abfc7149c7230d69a68844ef0c6ea572ca9239235ad07fa38d438721a32","manifest.webmanifest":"508033b805aa45d38fdc57009c5b267ccd1c1e0cf943d925cbeaa9d58f99eaa5","releases.json":"1e5ed5d059b9663baeb0e6844686dc7872896bbf3cad3ef09e341455d6a7520e","wallet-releases.js":"ba0b856dbcff286d82f33d45c5df90e392c7c98cce94143595598231dbea4a0a","guide.js":"8730bba83dd592361be45f9c85f9fc8505606d3f25b9d792e20832cd2c681e1d","guide-illustrations.js":"25ddd5fce75efbb9fc9628dfd1c8de1f313d34a101fc9e072779f253b875082c","guide.css":"aca388ca668e0189b9db3c045b80d7a52b4d64d4679bb838cf36b3ac2eeb0641","wallet-features.js":"cbe716954d2c1d8e6bbff2d4e3d4b65e29373ca9ff5a153781f54fe5e743ea9c","wallet-features.css":"756c678d70cd59afc362009824a7096f19284d3ca09b2876a1f117e1f66a1aca","wallet-categories.js":"fc58f4303eebbe180c916d3f746fd1797fba969222e563445f60dab31c06cd02","tutorial.js":"8ea894ca7580d0cd2ea5a8aeed91fc3114a58e1420023155314274b1ce3c6b59","tutorial.css":"f93e0c37fc35b96eaec6efe053e4fecee5d1ecd565d7db63c479d273e3d76360","pwa.js":"5f13661291cf33befe1bdb9844cfcdd0bc5d7e7872367c392249f5a643df9ddb","pwa.css":"41c2b9915e621eb0e74d8125714afb321de958547ecb9964ef8e8006712b36d8","assets/guide/budget.webp":"b3d7768b606c3e77471a479dc6ffb0cd0c0446dd5cee350d6dee60d6be3eb977","assets/guide/home.webp":"1f6768b36c717db237cf2b0363bc475f88ddd131e63732368fc7341166e0b38b","assets/guide/expense.webp":"6e287de4f1fb45bc52ad9d5d490043138cccbd0f8ff27aaa111ea632c511bf67","assets/guide/balance.webp":"7a1bd350960b459301c4dd72a0682ae680bb666f431f533fdfc8d2762f5bfbb4","assets/guide/review.webp":"00f6a8d5265da1e95332482de3e91c64fc67938bd7bdf1d525506e133454a7c0","assets/icons/wallet-180.png":"b968a3c3e28353f2af8b4dacc9ac88516889e963df5f06ab16f2c0fbd609a081","assets/icons/wallet-192.png":"f0bf564d70635a7679136d53c5577760e40180577d58b23705c144deaf905c13","assets/icons/wallet-512.png":"e57e57ee69044c555267693943730912393e7275326d3a25c6c7a7188e2ba502","assets/icons/wallet-maskable.png":"e57e57ee69044c555267693943730912393e7275326d3a25c6c7a7188e2ba502"};
const shell = [
  'index.html', 'manifest.webmanifest', 'releases.json', 'wallet-releases.js', 'guide.js', 'guide-illustrations.js', 'guide.css', 'wallet-features.js',
  'wallet-features.css', 'wallet-categories.js', 'tutorial.js', 'tutorial.css', 'pwa.js', 'pwa.css',
  'assets/guide/budget.webp', 'assets/guide/home.webp', 'assets/guide/expense.webp',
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
