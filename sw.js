'use strict';

const scope = new URL(self.registration.scope);
const cachePrefix = 'visual-wallet:' + scope.pathname + ':';
const cacheName = cachePrefix + '94db510ef4861e9f926b';
const shellHashes = {"index.html":"5c2bbdd80eb39f3f12c1a4e6de9c567f968169b5a3634da22bb6ce2b2c08f264","manifest.webmanifest":"508033b805aa45d38fdc57009c5b267ccd1c1e0cf943d925cbeaa9d58f99eaa5","releases.json":"95a7aaf296490859e600740d4bead145c2d7f9841f64e2b4b0acc8366c44869b","wallet-releases.js":"ba0b856dbcff286d82f33d45c5df90e392c7c98cce94143595598231dbea4a0a","guide.js":"29a68500a4b4bf181fb50274e12ec6796f848853f9620124cd5114ab97c258ec","guide-illustrations.js":"040362119f5ab0619ee475bd12761adf53a57ad402a228d8383825e33f46b7f9","guide.css":"037ee281934a7851f565f067b4ad4607b60b29cdfb0589199aa68b6aaf084f7d","wallet-features.js":"52765b0cf6c1d441683aebb6a403ad1b28afc40e982e4523b868a09b76f31376","wallet-features.css":"7e9fe72abc98964c69731c03284d96d726f9ca5ad8bd65ca972ccd4a778abe64","wallet-payment.js":"92fd6c4df66801f9e0f4c6a04c442e3fc05b11132816e13eb9703de212911634","wallet-categories.js":"cf775e0e7dbba651f884802a2a045de5465812ad8b8969a684ce023ff27991d1","tutorial.js":"5cd862aaeb58b7c51fdb03bb46c2344d9f8b2c9579286c06ff999c572692fd85","tutorial.css":"45fb8f86afef3a949e9457f2f4331f71c35c4d92be0ab51704a66a10fd96da59","pwa.js":"0ee1eb4053f421577aa25071232d1a3ab866480787c08b43df34fa3802e435c4","pwa.css":"41c2b9915e621eb0e74d8125714afb321de958547ecb9964ef8e8006712b36d8","assets/guide/empty.png":"65181bc4a55597fc5d915f911df4a9de82fe1561bdfe6ee3fc7da5931b1cba08","assets/guide/funds.png":"96d24f94754e3c778dd1d94ea47629f9ef481b747e911bb0c34892a1bd63d4bd","assets/guide/home.webp":"4f0a29d2516030e3616d531dca0f69c0e02308076baf8896c065221623bfdb90","assets/guide/expense.webp":"127d742f9cf239095401e5be323c6384ed7579e4a913d841f6e6009eb4b4b31d","assets/guide/balance.webp":"c7fced8c30b22cf1b5c8f2be7c771806382ad9ef90b65e40ea607afcdca32d8f","assets/guide/review.webp":"083ab5f535a118a5cd51cbfa54ad321d4f4cb1bfa32cb1da1e5a491c815804f2","assets/icons/wallet-180.png":"b968a3c3e28353f2af8b4dacc9ac88516889e963df5f06ab16f2c0fbd609a081","assets/icons/wallet-192.png":"f0bf564d70635a7679136d53c5577760e40180577d58b23705c144deaf905c13","assets/icons/wallet-512.png":"e57e57ee69044c555267693943730912393e7275326d3a25c6c7a7188e2ba502","assets/icons/wallet-maskable.png":"e57e57ee69044c555267693943730912393e7275326d3a25c6c7a7188e2ba502"};
const shell = [
  'index.html', 'manifest.webmanifest', 'releases.json', 'wallet-releases.js', 'guide.js', 'guide-illustrations.js', 'guide.css', 'wallet-features.js',
  'wallet-features.css', 'wallet-payment.js', 'wallet-categories.js', 'tutorial.js', 'tutorial.css', 'pwa.js', 'pwa.css',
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
