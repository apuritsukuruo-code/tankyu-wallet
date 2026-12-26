'use strict';

const scope = new URL(self.registration.scope);
const cachePrefix = 'visual-wallet:' + scope.pathname + ':';
const cacheName = cachePrefix + 'fda37314804d606b38b6';
const shellHashes = {"index.html":"ff85e17940e0464f09b4ba946a75aff13b1ad74b3ee8df4e4e6040aff3578eb9","manifest.webmanifest":"508033b805aa45d38fdc57009c5b267ccd1c1e0cf943d925cbeaa9d58f99eaa5","releases.json":"86bbf3dccf02555e2a2ab7f4879f06e04cfd3001d26d2fa60b1def9ad9136117","wallet-releases.js":"ba0b856dbcff286d82f33d45c5df90e392c7c98cce94143595598231dbea4a0a","guide.js":"658c00689bfac0eba416d2616788a60d3f5602b7dd60d65d53220a5945ea4ab8","guide-illustrations.js":"428b441be65d61905ff01b892169449afca441e509d144d0154bb9602cc1a07d","guide.css":"037ee281934a7851f565f067b4ad4607b60b29cdfb0589199aa68b6aaf084f7d","wallet-features.js":"51e8e1ecadb354f92951d38cf0e69a39eec4b74b1e3163bc7f7b0e09340cd88d","wallet-features.css":"319efe43e62333766275250b27140feb19667d435a1dd62e333f04d2289c9c48","wallet-categories.js":"11490410b1fb0ebced63fbe69ee8f14f536f41377af8699f7995ba182eef6ad4","tutorial.js":"08e3dd7606b993f60ac6ef4cda706e413d2eff189beb4f6d7d4f24ef5cd7f92c","tutorial.css":"b2d1f136cb57bc710cbdf7e68d47782ab5ed6974fff834786ba3cbaf7019516f","pwa.js":"f2e6399209d64a294d46b6d34641b81c4bb960dd95305bc1d0f710a177704779","pwa.css":"41c2b9915e621eb0e74d8125714afb321de958547ecb9964ef8e8006712b36d8","assets/guide/empty.png":"0ab6612247f36f90994cf8a0ee6170cc801bd80b6c44efe66431674a53c907e5","assets/guide/funds.png":"9c53aed0c3983f20ab0f69ff1ddd568f9d440b0c85c231532604d26e7ffcd236","assets/guide/home.webp":"1f6768b36c717db237cf2b0363bc475f88ddd131e63732368fc7341166e0b38b","assets/guide/expense.webp":"6e287de4f1fb45bc52ad9d5d490043138cccbd0f8ff27aaa111ea632c511bf67","assets/guide/balance.webp":"7a1bd350960b459301c4dd72a0682ae680bb666f431f533fdfc8d2762f5bfbb4","assets/guide/review.webp":"00f6a8d5265da1e95332482de3e91c64fc67938bd7bdf1d525506e133454a7c0","assets/icons/wallet-180.png":"b968a3c3e28353f2af8b4dacc9ac88516889e963df5f06ab16f2c0fbd609a081","assets/icons/wallet-192.png":"f0bf564d70635a7679136d53c5577760e40180577d58b23705c144deaf905c13","assets/icons/wallet-512.png":"e57e57ee69044c555267693943730912393e7275326d3a25c6c7a7188e2ba502","assets/icons/wallet-maskable.png":"e57e57ee69044c555267693943730912393e7275326d3a25c6c7a7188e2ba502"};
const shell = [
  'index.html', 'manifest.webmanifest', 'releases.json', 'wallet-releases.js', 'guide.js', 'guide-illustrations.js', 'guide.css', 'wallet-features.js',
  'wallet-features.css', 'wallet-categories.js', 'tutorial.js', 'tutorial.css', 'pwa.js', 'pwa.css',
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
