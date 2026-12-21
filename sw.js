'use strict';

const scope = new URL(self.registration.scope);
const cachePrefix = 'visual-wallet:' + scope.pathname + ':';
const cacheName = cachePrefix + 'cddaa079b9e84abcb612';
const shellHashes = {"index.html":"226f70e81bd8e9f558879869fe1d49fc0a05644d8acdd7123b7d2d4bd56908a5","manifest.webmanifest":"508033b805aa45d38fdc57009c5b267ccd1c1e0cf943d925cbeaa9d58f99eaa5","releases.json":"842a619b3a83f2a649d611e69559478ea59143aa39c869f5384eb891f93389d5","wallet-releases.js":"ba0b856dbcff286d82f33d45c5df90e392c7c98cce94143595598231dbea4a0a","guide.js":"658c00689bfac0eba416d2616788a60d3f5602b7dd60d65d53220a5945ea4ab8","guide-illustrations.js":"b5ca0a336134e5ef3d01b50ce3cf336c01a4e87faf5d99628d5888d8881c2907","guide.css":"5286f4fbeef2fe2fc00dd0b7b33ec6a7657aaebbd6e5da9194b2fae5c1f3965d","wallet-features.js":"4bdab0f6f1a9de7853b80c89ac74766157c2a5d012a0be3a93badd5f2ce04a8a","wallet-features.css":"e83f71254e545b8671908bb8cb4707170bec3162afaa9b399566dee714603fbb","wallet-categories.js":"fc58f4303eebbe180c916d3f746fd1797fba969222e563445f60dab31c06cd02","tutorial.js":"927fdaa9f768b028dc5b39e4558b37d7a06449d388cc7554147e0cc80ff38a6c","tutorial.css":"2093aa550a41257e8ec7a23ddd7c05c748066af798033c7a8dc6a41370cca315","pwa.js":"324f1e4febb2c83487e5f5491f217ff9a00f69218f4efed0f364a0f49fa7783e","pwa.css":"41c2b9915e621eb0e74d8125714afb321de958547ecb9964ef8e8006712b36d8","assets/guide/empty.png":"0ab6612247f36f90994cf8a0ee6170cc801bd80b6c44efe66431674a53c907e5","assets/guide/funds.png":"4d1111bd93193c7d55010e8b44222979f11cf444146eecbbe3f3bf653f21769d","assets/guide/home.webp":"1f6768b36c717db237cf2b0363bc475f88ddd131e63732368fc7341166e0b38b","assets/guide/expense.webp":"6e287de4f1fb45bc52ad9d5d490043138cccbd0f8ff27aaa111ea632c511bf67","assets/guide/balance.webp":"7a1bd350960b459301c4dd72a0682ae680bb666f431f533fdfc8d2762f5bfbb4","assets/guide/review.webp":"00f6a8d5265da1e95332482de3e91c64fc67938bd7bdf1d525506e133454a7c0","assets/icons/wallet-180.png":"b968a3c3e28353f2af8b4dacc9ac88516889e963df5f06ab16f2c0fbd609a081","assets/icons/wallet-192.png":"f0bf564d70635a7679136d53c5577760e40180577d58b23705c144deaf905c13","assets/icons/wallet-512.png":"e57e57ee69044c555267693943730912393e7275326d3a25c6c7a7188e2ba502","assets/icons/wallet-maskable.png":"e57e57ee69044c555267693943730912393e7275326d3a25c6c7a7188e2ba502"};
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
