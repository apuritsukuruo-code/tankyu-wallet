'use strict';

const scope = new URL(self.registration.scope);
const cachePrefix = 'visual-wallet:' + scope.pathname + ':';
const cacheName = cachePrefix + '37038ddcbc7d02cdebf0';
const shellHashes = {"index.html":"f2387b250108038420c8c1efca8005c13e3f403b68a04cddb1080d79afafccbe","manifest.webmanifest":"508033b805aa45d38fdc57009c5b267ccd1c1e0cf943d925cbeaa9d58f99eaa5","releases.json":"80f0c4eb906618cd4ded6cd3385cc47ec6a38b88f657008c393a1b1fc59be0b6","wallet-releases.js":"ba0b856dbcff286d82f33d45c5df90e392c7c98cce94143595598231dbea4a0a","guide.js":"da556bb88fb97eed32f70479bdb12b8ca3ed6422695af6a3bca5c8a212212ca6","guide-illustrations.js":"040362119f5ab0619ee475bd12761adf53a57ad402a228d8383825e33f46b7f9","guide.css":"037ee281934a7851f565f067b4ad4607b60b29cdfb0589199aa68b6aaf084f7d","wallet-features.js":"ce980a3c654215a68d3e6a7257cdf6983c235a80e0632e0814c6ae1caefa427a","wallet-features.css":"639149ead555ad4ca517b33627fb294c5a3ba37cd795068f081c236186bd2617","wallet-decisions.js":"c7ad58b5eb205a3dc8b8aa29da7a15fa0db1fc9bc3fb496f572279330c922615","wallet-dates.js":"d3f9b522ce0aa3c7c56a93ac0d565f2b1add96becb36d491165a51f0102e8743","wallet-quick.js":"7795de1a95969887a20648c117b423270370cd210b56c1704c27a49be0400d93","wallet-review.js":"736ea6f689f191f6d9ccf44b39084774c4b8409c57dc76eea6ed4c9d2eb8a54b","wallet-payment.js":"8097aa6c28d707ccc00b05468769b29296cf580f082a34c1407658dc1cfec0ab","wallet-categories.js":"cf775e0e7dbba651f884802a2a045de5465812ad8b8969a684ce023ff27991d1","tutorial.js":"62a4371e4394c5f312f1eee344b0ead482c2fa54781a01f88ff5d2fe30ca767c","tutorial.css":"f180bf5c807298e93fa211c14402858c2662dede2189ba3f67afa637c7da713c","pwa.js":"f2400a81827f1b6ffc48bc13cfbcd3d89c77153b526af0de272df27c1cb63068","pwa.css":"41c2b9915e621eb0e74d8125714afb321de958547ecb9964ef8e8006712b36d8","assets/guide/empty.png":"1e14cc8f2e916a0c597a9f1feb2b99d3b0427ba9506de31ccd1e926239d5b7cf","assets/guide/funds.png":"96d24f94754e3c778dd1d94ea47629f9ef481b747e911bb0c34892a1bd63d4bd","assets/guide/home.webp":"ba99535d7baf7b8a1b9e9572483fbf105ee695246ee20e44a7f6ef4038cc8f81","assets/guide/expense.webp":"77db09c20ab91aaa9346633096430916c3ab57325f42bb9c5e21dcc14c3e1ac7","assets/guide/balance.webp":"cfdbd2a60b94ee933b6399bfd28ce43496d3b87cdff0bd0d880fe7eaa5b29b1e","assets/guide/review.webp":"0ba41a1997b51e0635ce116dde698e21475d6946afc6749b63abba90b709b983","assets/icons/wallet-180.png":"b968a3c3e28353f2af8b4dacc9ac88516889e963df5f06ab16f2c0fbd609a081","assets/icons/wallet-192.png":"f0bf564d70635a7679136d53c5577760e40180577d58b23705c144deaf905c13","assets/icons/wallet-512.png":"e57e57ee69044c555267693943730912393e7275326d3a25c6c7a7188e2ba502","assets/icons/wallet-maskable.png":"e57e57ee69044c555267693943730912393e7275326d3a25c6c7a7188e2ba502"};
const shell = [
  'index.html', 'manifest.webmanifest', 'releases.json', 'wallet-releases.js', 'guide.js', 'guide-illustrations.js', 'guide.css', 'wallet-features.js',
  'wallet-features.css', 'wallet-decisions.js', 'wallet-dates.js', 'wallet-quick.js', 'wallet-review.js', 'wallet-payment.js', 'wallet-categories.js', 'tutorial.js', 'tutorial.css', 'pwa.js', 'pwa.css',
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
