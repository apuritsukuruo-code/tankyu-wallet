'use strict';

// 公開する値だけを設定。VAPID 秘密鍵は Worker のシークレットに保存する。
const WALLET_PUSH_API = 'https://tankyu-wallet.apuritsukuruo.workers.dev';
const WALLET_VAPID_KEY = 'BF8ww8ZudY2s7sEIsLzYVf4o9dkJN0BIFVxmmeo6wpVboxNDyt5Rlub9RM_RYcllzvwqAAwJXVbmZ8ny0ZgzEo0';
const walletPushKey = 'visualWallet.push.v1';
const reviewRoute = '#pending-review';
let installPrompt;
let walletWorker;
let pushSync;
let pushSyncAgain = false;
let pushedSnapshot = '';
let pushStatus = '';

function walletStandalone() {
  return navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
}

function walletAppleMobile() {
  return /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

window.addEventListener('beforeinstallprompt', event => {
  event.preventDefault();
  installPrompt = event;
  updateInstallButtons();
});
window.addEventListener('appinstalled', () => {
  installPrompt = undefined;
  updateInstallButtons();
});

function updateInstallButtons() {
  document.querySelectorAll('[data-wallet-install]').forEach(button => { button.hidden = !installPrompt; });
}

function renderInstallInstructions(container) {
  if (walletStandalone()) {
    container.innerHTML = '<p>ホーム画面から Visual Wallet を起動しています。</p>';
    return;
  }
  if (walletAppleMobile()) {
    container.innerHTML = `
      <ol class="wallet-install-steps">
        <li><span aria-hidden="true">⇧</span>Safariの共有ボタンを押す。</li>
        <li><span aria-hidden="true">＋</span>「ホーム画面に追加」を選ぶ。</li>
        <li><span aria-hidden="true">☑</span>「Webアプリとして開く」があればオンにする。</li>
        <li><span aria-hidden="true">✓</span>「追加」を押す。</li>
        <li><span aria-hidden="true">▣</span>ホーム画面のVisual Walletを開く。</li>
      </ol>
      <p class="wallet-pwa-note">追加後にデータが表示されない場合は、Safari版の「設定 → データ管理」でJSONを書き出し、ホーム画面から開いたアプリで読み込んでください。</p>`;
    return;
  }
  const android = /Android/i.test(navigator.userAgent);
  container.innerHTML = `
    <button class="btn btn--primary" type="button" data-wallet-install hidden>Visual Walletをインストール</button>
    <p>${android ? 'ブラウザのメニューから「アプリをインストール」または「ホーム画面に追加」を選べます。' :
      '対応ブラウザでは、アドレスバーのインストールアイコンやブラウザのメニューから追加できます。'}</p>`;
  container.querySelector('button').addEventListener('click', async () => {
    if (!installPrompt) return;
    const prompt = installPrompt;
    installPrompt = undefined;
    updateInstallButtons();
    try { await prompt.prompt(); } catch { /* ブラウザのメニューからも追加できる */ }
  });
  updateInstallButtons();
}

function readPushPreferences() {
  try {
    const saved = JSON.parse(localStorage.getItem(walletPushKey));
    if (saved && validNotificationTime(saved.time)) return saved;
  } catch { /* 初期値を使う */ }
  return { enabled: false, time: '20:00', token: '', removePending: false };
}

function storePushPreferences(value) {
  localStorage.setItem(walletPushKey, JSON.stringify(value));
}

function validNotificationTime(time) {
  return typeof time === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time);
}

function walletPushBlock() {
  if (!WALLET_PUSH_API || !WALLET_VAPID_KEY) return 'プッシュ通知の配信先は未設定です。アプリを開くと回答できる振り返りを確認できます。';
  if (demoMode) return '通知の設定は通常モードで行えます。';
  if (walletAppleMobile() && !walletStandalone()) return 'iPhone・iPadではホーム画面に追加し、そのアプリから通知を設定してください。';
  if (!('PushManager' in window) || !('Notification' in window) || !('serviceWorker' in navigator)) return 'このブラウザではプッシュ通知を利用できません。';
  if (Notification.permission === 'denied') return '通知は拒否されています。変更するには端末やブラウザの通知設定をご確認ください。';
  return '';
}

function renderNotificationGuide(container, close) {
  const apple = walletAppleMobile();
  container.innerHTML = `
    ${apple ? '<p>iPhone・iPadでは、ホーム画面へ追加したアプリを開いてから通知を設定します。</p>' : ''}
    <p role="status"></p>
    <button class="btn btn--primary" type="button">通知を有効にする</button>
    <button class="btn btn--outline" type="button">あとで設定する</button>`;
  const [enable, later] = container.querySelectorAll('button');
  const status = container.querySelector('[role="status"]');
  function update() {
    const reason = walletPushBlock();
    const enabled = readPushPreferences().enabled;
    enable.disabled = !!reason || enabled;
    status.textContent = reason || pushStatus;
  }
  enable.addEventListener('click', async () => {
    enable.disabled = true;
    try { await enableWalletPush(); } catch (error) { pushStatus = error.message; }
    update();
  });
  later.addEventListener('click', close);
  update();
}

function renderPwaSettings() {
  const container = document.getElementById('wallet-pwa-settings');
  if (!container) return;
  const prefs = readPushPreferences();
  const permission = typeof Notification === 'undefined' ? '利用不可' :
    ({ granted: '許可済み', denied: '拒否', default: '未確認' })[Notification.permission];
  const reason = walletPushBlock();
  container.innerHTML = `
    <details>
      <summary>ホーム画面への追加方法</summary>
      <div class="wallet-pwa-panel" data-install-help></div>
    </details>
    <h2>振り返り通知</h2>
    <p>通知の許可状況 ${permission}</p>
    <label for="wallet-notification-time">翌日の通知時刻</label>
    <input class="field__input" type="time" id="wallet-notification-time" ${demoMode ? 'disabled' : ''}>
    <p>振り返りに回答できる翌日6時より前を選んだ場合は、6時に通知します。</p>
    <div class="settings-actions">
      <button class="btn btn--outline" type="button" id="wallet-toggle-push">${prefs.enabled ? '通知をオフにする' : '通知を有効にする'}</button>
      <button class="btn btn--outline" type="button" id="wallet-test-push">テスト通知</button>
    </div>
    <p id="wallet-push-status" role="status"></p>
    <details>
      <summary>通知が届かない場合</summary>
      <p>端末の通知設定や集中モードを確認してください。オフライン中の変更は再接続後に同期されます。予定時刻を大幅に過ぎた通知は送信しません。iPhone・iPadではホーム画面に追加したアプリが必要です。</p>
    </details>`;
  renderInstallInstructions(container.querySelector('[data-install-help]'));
  const time = container.querySelector('#wallet-notification-time');
  time.value = prefs.time;
  time.addEventListener('change', () => {
    if (!validNotificationTime(time.value)) { time.value = readPushPreferences().time; return; }
    try {
      storePushPreferences({ ...readPushPreferences(), time: time.value });
      syncWalletPush();
    } catch { showWalletPushStatus('通知時刻を保存できませんでした。'); }
  });
  const toggle = container.querySelector('#wallet-toggle-push');
  toggle.disabled = demoMode || (!!reason && !prefs.enabled);
  toggle.addEventListener('click', async () => {
    toggle.disabled = true;
    try {
      if (readPushPreferences().enabled) await disableWalletPush();
      else await enableWalletPush();
    } catch (error) { pushStatus = error.message; }
    renderPwaSettings();
  });
  const test = container.querySelector('#wallet-test-push');
  test.disabled = !!reason || !prefs.enabled;
  test.addEventListener('click', async () => {
    test.disabled = true;
    try {
      await syncWalletPush();
      if (!pushedSnapshot) { test.disabled = false; return; }
      await walletPushRequest('test', 'POST', readPushPreferences().token);
      showWalletPushStatus('テスト通知の送信を受け付けました。');
    } catch (error) { showWalletPushStatus(error.message); }
    setTimeout(() => { if (test.isConnected) test.disabled = false; }, 60000);
  });
  showWalletPushStatus(pushStatus);
}

function showWalletPushStatus(message) {
  pushStatus = message;
  const label = document.getElementById('wallet-push-status');
  if (label) {
    const prefs = readPushPreferences();
    label.textContent = prefs.removePending ? (message || '通知の解除を同期中です。') :
      walletPushBlock() || message || (prefs.enabled ? '通知は未同期です。' : '通知はオフです。');
  }
}

function localReviewDate(date) {
  return getLocalYearMonth(date) + '-' + String(date.getDate()).padStart(2, '0');
}

function planWalletReminders(data, time, now) {
  if (!validNotificationTime(time)) return [];
  const [hour, minute] = time.split(':').map(Number);
  const reminders = new Map();
  for (const tx of data?.transactions || []) {
    if (tx.deletedAt != null || getSatisfactionObj(tx).status !== 'pending' ||
        typeof tx.localDate !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(tx.localDate)) continue;
    const [year, month, day] = tx.localDate.split('-').map(Number);
    const due = new Date(year, month - 1, day + 1, hour, minute);
    const earliest = new Date(year, month - 1, day + 1, 6);
    const at = Math.max(+due, +earliest, Date.parse(tx.eligibleAt) || 0);
    if (at < +now - 10 * 60000 || at > +now + 3 * 86400000) continue;
    const id = localReviewDate(due);
    reminders.set(id, Math.max(at, reminders.get(id) || 0));
  }
  return Array.from(reminders, ([id, at]) => ({ id, at })).sort((a, b) => a.at - b.at);
}

function subscriptionKey() {
  const key = WALLET_VAPID_KEY.replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(key.padEnd(Math.ceil(key.length / 4) * 4, '=')), c => c.charCodeAt(0));
}

async function walletPushRequest(path, method, token, body) {
  const response = await fetch(new URL(path, WALLET_PUSH_API + '/'), {
    method,
    headers: { Authorization: 'Bearer ' + token, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store',
    signal: AbortSignal.timeout(12000),
  });
  if (!response.ok) throw new Error(response.status === 429 ? '送信回数の上限に達しました。時間をおいてお試しください。' : '通知サービスと同期できませんでした。');
}

async function enableWalletPush() {
  const reason = walletPushBlock();
  if (reason) throw new Error(reason);
  // 許可を求める呼び出しはユーザーのクリックから直接行う。
  const permission = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
  if (permission !== 'granted') throw new Error('通知は有効になっていません。');
  const prefs = readPushPreferences();
  const token = prefs.token || Array.from(crypto.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2, '0')).join('');
  storePushPreferences({ ...prefs, enabled: true, token, removePending: false });
  await syncWalletPush();
}

async function disableWalletPush() {
  const prefs = readPushPreferences();
  storePushPreferences({ ...prefs, enabled: false, removePending: !!prefs.token });
  pushedSnapshot = '';
  showWalletPushStatus('通知の解除を同期中です。');
  await syncWalletPush();
}

function syncWalletPush() {
  if (!WALLET_PUSH_API || !WALLET_VAPID_KEY || !walletWorker) return Promise.resolve();
  if (pushSync) { pushSyncAgain = true; return pushSync; }
  const run = async () => {
    do {
      pushSyncAgain = false;
      try { await syncWalletPushOnce(); }
      catch {
        pushedSnapshot = '';
        showWalletPushStatus(readPushPreferences().removePending ?
          '通知の解除は未同期です。接続後に端末と配信先の解除を再試行します。' :
          '通知は未同期です。接続後に再試行します。');
      }
    } while (pushSyncAgain);
  };
  pushSync = (navigator.locks?.request ? navigator.locks.request(walletPushKey, run) : run())
    .finally(() => { pushSync = undefined; });
  return pushSync;
}

async function syncWalletPushOnce() {
  const prefs = readPushPreferences();
  if ((!prefs.enabled && !prefs.removePending) || !prefs.token) return;
  const reg = await walletWorker;
  if (!reg.active) return;
  let subscription = await reg.pushManager.getSubscription();
  if (prefs.removePending || Notification.permission === 'denied') {
    const results = await Promise.allSettled([
      subscription?.unsubscribe(),
      walletPushRequest('device', 'DELETE', prefs.token),
    ]);
    if (results.some(result => result.status === 'rejected')) throw new Error('解除は未同期です。');
    if (readPushPreferences().enabled === prefs.enabled) {
      storePushPreferences({ ...readPushPreferences(), enabled: false, removePending: false });
    }
    pushedSnapshot = '';
    showWalletPushStatus('通知はオフです。');
    return;
  }
  if (Notification.permission !== 'granted' || (walletAppleMobile() && !walletStandalone())) return;
  const applicationServerKey = subscriptionKey();
  const existingKey = subscription?.options?.applicationServerKey;
  if (existingKey) {
    const bytes = new Uint8Array(existingKey);
    if (bytes.length !== applicationServerKey.length || bytes.some((byte, index) => byte !== applicationServerKey[index])) {
      pushedSnapshot = '';
      if (navigator.onLine === false) {
        showWalletPushStatus('通知の再登録は接続後に行います。');
        return;
      }
      showWalletPushStatus('新しい公開鍵で通知を再登録しています。');
      const removed = await subscription.unsubscribe();
      if (!removed && await reg.pushManager.getSubscription()) {
        throw new Error('以前の通知購読を解除できませんでした。');
      }
      subscription = null;
    }
  }
  const currentPrefs = readPushPreferences();
  if (!currentPrefs.enabled || currentPrefs.removePending || currentPrefs.token !== prefs.token ||
      Notification.permission !== 'granted') return;
  subscription ||= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey });
  const latestPrefs = readPushPreferences();
  if (!latestPrefs.enabled || latestPrefs.removePending || latestPrefs.token !== prefs.token ||
      Notification.permission !== 'granted') return;
  const normalData = loadData().data;
  const days = planWalletReminders(normalData, latestPrefs.time, new Date());
  const json = subscription.toJSON();
  const snapshot = { subscription: { endpoint: json.endpoint, keys: json.keys }, days };
  const signature = JSON.stringify([prefs.token, snapshot]);
  if (signature !== pushedSnapshot) {
    showWalletPushStatus('通知を同期中です。');
    await walletPushRequest('device', 'PUT', prefs.token, snapshot);
    pushedSnapshot = signature;
  }
  showWalletPushStatus(days.length ? '通知の設定を同期しました。' : '通知はオンです。現在、新しい通知の予定はありません。');
}

function clearPendingReviewRoute() {
  if (location.hash === reviewRoute) history.replaceState(history.state, '', location.pathname + location.search);
}

function enterPendingReview() {
  sessionSkipped.clear();
  history.replaceState(history.state, '', reviewRoute);
  showPendingReview();
}

function showSetupReviewLink() {
  const summary = document.getElementById('setup-pending-review');
  const count = appData ? getPendingReviews(appData, new Date()).length : 0;
  if (!summary || !count || demoMode) return;
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'btn btn--outline';
  button.textContent = '未回答の振り返りを開く（' + count + '件）';
  button.addEventListener('click', enterPendingReview);
  summary.appendChild(button);
  summary.hidden = false;
}

function showPendingReview() {
  activeMonth = getLocalYearMonth();
  const now = new Date();
  const pending = appData ? getPendingReviews(appData, now) : [];
  const tx = pending.find(item => !sessionSkipped.has(item.id));
  renderScreen(`
    <div class="page" role="main">
      <header class="app-header">
        <button class="btn-back" id="pending-review-back" type="button">← ホームへ</button>
        <h1 class="app-header__title" tabindex="-1">未回答の振り返り</h1>
      </header>
      <div class="container">
        <p class="wallet-pending-summary">回答できる振り返り <strong>${pending.length}件</strong></p>
        ${tx ? buildReviewCardHtml(tx, pending.length, now, appData) :
          '<p>' + (pending.length ? 'あとで回答する振り返りがあります。' : '回答できる振り返りはありません。') + '</p>'}
      </div>
    </div>`);
  const memo = document.getElementById('review-card-memo');
  if (memo && tx) memo.textContent = tx.memo;
  document.querySelector('.container').addEventListener('click', handleHomeClick);
  document.getElementById('review-memo-toggle')?.addEventListener('click', handleMemoToggle);
  document.getElementById('pending-review-back').addEventListener('click', () => {
    clearPendingReviewRoute();
    showHomeScreen();
  });
  document.querySelector('.app-header__title').focus();
}

function hasWalletDraft() {
  return [...document.querySelectorAll('#app form input:not([type="radio"]):not([type="checkbox"]), #app form textarea')]
    .some(input => input.value !== input.defaultValue) ||
    !!document.querySelector('.edit-form, #spend-form [aria-pressed="true"], #setup-form input:checked, #import-confirm-btn, #wallet-guide[open], #add-funds-dialog[open]');
}

function offerWalletUpdate(registration) {
  if (!registration.waiting || !navigator.serviceWorker.controller) return;
  if (document.getElementById('wallet-update')) return;
  const notice = document.createElement('div');
  notice.id = 'wallet-update';
  notice.className = 'wallet-update';
  notice.innerHTML = '<p role="status">新しいバージョンを利用できます。</p><button class="btn btn--outline" type="button">更新する</button>';
  const button = notice.querySelector('button');
  function reloadIfSafe() {
    if (hasWalletDraft()) {
      notice.querySelector('p').textContent = '入力中の内容を保存するか、入力画面を閉じてから更新してください。';
      button.disabled = false;
      return false;
    }
    return true;
  }
  button.addEventListener('click', () => {
    if (!reloadIfSafe()) return;
    if (!registration.waiting) { location.reload(); return; }

    button.disabled = true;
    // 別タブでの起動やユーザー入力が非同期の切り替え中に起きることがある。
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (reloadIfSafe()) location.reload();
    }, { once: true });
    registration.waiting.postMessage('activate-wallet-update');
  });
  document.body.prepend(notice);
}

function updateWalletBadge() {
  if (!walletStandalone() || !navigator.setAppBadge) return;
  const data = loadData().data;
  const pending = data ? getPendingReviews(data, new Date()).length : 0;
  (pending ? navigator.setAppBadge(pending) : navigator.clearAppBadge()).catch(() => {});
}

document.addEventListener('DOMContentLoaded', () => {
  if ('serviceWorker' in navigator) {
    walletWorker = navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' })
      .then(async registration => {
        offerWalletUpdate(registration);
        registration.addEventListener('updatefound', () => {
          const worker = registration.installing;
          worker?.addEventListener('statechange', () => offerWalletUpdate(registration));
        });
        return navigator.serviceWorker.ready;
      });
    walletWorker.then(syncWalletPush).catch(() => showWalletPushStatus('オフライン機能の準備ができませんでした。'));
    navigator.serviceWorker.addEventListener('message', event => {
      if (event.data !== 'open-wallet-review') return;
      if (hasWalletDraft() && !window.confirm('入力中の画面を閉じて、振り返りを開きますか？')) return;
      const guide = document.getElementById('wallet-guide');
      if (guide.open) guide.close();
      if (demoMode) { demoMode = false; resetWalletSession(); }
      history.replaceState(history.state, '', reviewRoute);
      init();
    });
  }
  const refresh = () => {
    syncWalletPush();
    updateWalletBadge();
  };
  document.addEventListener('wallet-data-saved', () => queueMicrotask(refresh));
  const checkForUpdate = () => {
    walletWorker?.then(registration => {
      offerWalletUpdate(registration);
      return registration.update();
    }).catch(() => {});
  };
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    refresh();
    checkForUpdate();
  });
  window.addEventListener('pageshow', checkForUpdate);
  window.addEventListener('online', () => {
    refresh();
    checkForUpdate();
  });
  window.addEventListener('storage', event => {
    if (event.key === walletPushKey || event.key === STORAGE_KEY) refresh();
  });
  window.addEventListener('focus', refresh);
  setInterval(refresh, 60000);
  refresh();
});
