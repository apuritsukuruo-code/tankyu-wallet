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
let pushReport;
const walletReminderGrace = 15 * 60000; // Worker MAX_LATE と同じ。再試行でも延長しない。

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

async function promptWalletInstall() {
  if (!installPrompt) return;
  const prompt = installPrompt;
  installPrompt = undefined;
  updateInstallButtons();
  try { await prompt.prompt(); } catch { /* 手動の手順は引き続き表示する */ }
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

function renderPwaSettings() {
  const container = document.getElementById('wallet-pwa-settings');
  if (!container) return;
  const prefs = readPushPreferences();
  const permission = typeof Notification === 'undefined' ? '利用不可' :
    ({ granted: '許可済み', denied: '拒否', default: '未確認' })[Notification.permission];
  const reason = walletPushBlock();
  container.innerHTML = `
    <p>通知の許可状況 ${permission}</p>
    <label for="wallet-notification-time">通知時刻</label>
    <input class="field__input" type="time" id="wallet-notification-time" ${demoMode ? 'disabled' : ''}>
    <p>過去の支出をあとから記録した場合は、次の通知時刻にまとめます。</p>
    <div class="settings-actions">
      <button class="btn btn--outline" type="button" id="wallet-toggle-push">${prefs.enabled ? '通知をオフにする' : '通知を有効にする'}</button>
      <button class="btn btn--outline" type="button" id="wallet-test-push">テスト通知</button>
    </div>
    <p id="wallet-push-status" role="status"></p>
    <dl class="wallet-delivery" id="wallet-delivery"></dl>
    <button class="btn btn--outline" type="button" id="wallet-resync">予約を再同期</button>
    <h3>予約テスト</h3>
    <p>この端末だけに、通常の振り返りとは別に通知します。予約後はアプリを閉じてもかまいません。</p>
    <button class="btn btn--outline" type="button" id="wallet-alarm-test">3分後にテスト通知を予約</button>
    <p id="wallet-alarm-result" role="status"></p>
    <p>配信サービスが受理しても、端末に届いたかどうかは確認できません。結果不明の場合は重複を防ぐため再送しません。</p>
    <details>
      <summary>通知が届かない場合</summary>
      <p>端末の通知設定や集中モードを確認してください。オフライン中の変更は再接続後に同期されます。予定時刻を大幅に過ぎた通知は送信しません。iPhone・iPadではホーム画面に追加したアプリが必要です。</p>
    </details>`;
  const time = container.querySelector('#wallet-notification-time');
  time.value = prefs.time;
  time.addEventListener('change', () => {
    if (!validNotificationTime(time.value)) { time.value = readPushPreferences().time; return; }
    try {
      storePushPreferences({ ...readPushPreferences(), time: time.value });
      displayNotificationPreference(readPushPreferences());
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
  const resync = container.querySelector('#wallet-resync');
  resync.disabled = !!reason || !prefs.enabled;
  resync.addEventListener('click', async () => {
    resync.disabled = true;
    pushedSnapshot = '';
    await syncWalletPush();
    resync.disabled = false;
  });
  const alarmTest = container.querySelector('#wallet-alarm-test');
  alarmTest.disabled = !!reason || !prefs.enabled;
  alarmTest.addEventListener('click', async () => {
    alarmTest.disabled = true;
    const current = readPushPreferences();
    try {
      if (!current.enabled || current.token !== prefs.token) return;
      const report = await walletPushRequest('scheduled-test', 'POST', current.token);
      if (!readPushPreferences().enabled) return;
      pushReport = report;
      renderDeliveryReport();
    } catch (error) {
      container.querySelector('#wallet-alarm-result').textContent =
        '予約を確認できません。再同期して状況をご確認ください。';
    } finally { alarmTest.disabled = false; }
  });
  showWalletPushStatus(pushStatus);
  renderDeliveryReport();
  if (prefs.enabled && !reason) syncWalletPush();
}

function renderDeliveryReport() {
  const list = document.getElementById('wallet-delivery');
  if (!list || demoMode) return;
  const prefs = readPushPreferences();
  const counts = new Map();
  const local = prefs.enabled ? planWalletReminders(loadData().data, prefs.time, new Date(), counts)[0] : null;
  const report = prefs.enabled && pushReport;
  const next = report?.days?.[0];
  const fmt = at => new Date(at).toLocaleString('ja-JP', {
    year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
  const status = job => ({
    scheduled: '予約済み', sending: '送信処理中', accepted: '配信サービス受理済み',
    failed: '送信失敗', unknown: '結果不明', expired: '期限切れ',
  })[job.status];
  const response = job => {
    // Older results and ambiguous transport failures have no provider response.
    const delivery = job.delivery;
    if (!delivery?.httpStatus) return '';
    const provider = delivery.provider === 'apple' ? 'Apple ' : '';
    const reason = delivery.reason ? '・' + delivery.reason : '';
    return '（' + provider + 'HTTP ' + delivery.httpStatus + reason + '）';
  };
  const describe = job => job ? fmt(job.at) + '・' + status(job) + response(job) : 'なし';
  const retry = job => job?.retryAt ? fmt(job.retryAt) + ' に再試行（' + job.attempts + '/' + report.maxRetries + '回目）' :
    job?.attempts > 1 ? (job.attempts - 1) + '回再試行・' + status(job) : '再試行予定なし';
  const confirmed = job => job.status !== 'scheduled' || (report.alarmAt && report.alarmAt <= Math.max(job.at, Date.now()))
    ? describe(job) : 'アラーム未確認';
  const last = next?.retryAt ? next : report?.last;
  const rows = [
    ['端末の次回予定（現地時間）', local ? fmt(local.at) : 'なし'],
    ['振り返り対象', (counts.get(local?.id) || 0) + '件'],
    ['サーバーの次回予約', !report ? '未確認' : !report.registered ? '購読未登録' : next ? confirmed(next) : '予約なし'],
    ['最終同期', report?.syncedAt ? fmt(report.syncedAt) : '未確認'],
    ['前回の予約通知', !report ? '未確認' : last ? fmt(last.updated) + '・' + status(last) + response(last) : '記録なし'],
    ['再試行', report ? retry(next?.attempts ? next : last) : '未確認'],
  ];
  list.replaceChildren();
  for (const [label, value] of rows) {
    const term = document.createElement('dt');
    const detail = document.createElement('dd');
    term.textContent = label;
    detail.textContent = value;
    list.append(term, detail);
  }
  document.getElementById('wallet-alarm-result').textContent = !report ? '予約テスト未確認' :
    report.test ? confirmed(report.test) + '・' + retry(report.test) : '予約テストなし';
}

function displayNotificationPreference(prefs) {
  const state = document.getElementById('notification-state');
  if (state) state.textContent = demoMode ? 'デモ中' : prefs.enabled ? 'オン · ' + prefs.time : 'オフ';
}

function showWalletPushStatus(message) {
  pushStatus = message;
  const label = document.getElementById('wallet-push-status');
  if (label) {
    const prefs = readPushPreferences();
    displayNotificationPreference(prefs);
    label.textContent = prefs.removePending ? (message || '通知の解除を同期中です。') :
      walletPushBlock() || message || (prefs.enabled ? '通知は未同期です。' : '通知はオフです。');
  }
}

function localReviewDate(date) {
  return getLocalYearMonth(date) + '-' + String(date.getDate()).padStart(2, '0');
}

// Device-only delivery bookkeeping. Keep calendar slots only, never transaction
// IDs, amounts, notes, credentials or the subscription. A PUT of uncertain
// outcome counts as attempted so reconnection cannot repeat it on another day.
const reminderSlotsKey = walletPushKey + '.slots';
function readReminderSlots() {
  try {
    const value = JSON.parse(localStorage.getItem(reminderSlotsKey));
    if (Array.isArray(value?.attempted) && value.deferred && typeof value.deferred === 'object') return value;
  } catch { /* The original schedule is safe if no device metadata is available. */ }
  return { attempted: [], deferred: {} };
}

function planWalletReminders(data, time, now, counts, slots = readReminderSlots(), next = null) {
  if (!validNotificationTime(time)) return [];
  const [hour, minute] = time.split(':').map(Number);
  const reminders = new Map();
  for (const tx of data?.transactions || []) {
    if (tx.deletedAt != null || getSatisfactionObj(tx).status !== 'pending' ||
        typeof tx.localDate !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(tx.localDate)) continue;
    const [year, month, day] = tx.localDate.split('-').map(Number);
    let due = new Date(year, month - 1, day + 1, hour, minute);
    // Anchor late entries to registration (or the correction that reopened
    // review), not each sync. A resync never creates daily repeat reminders.
    const from = new Date(tx.reviewFrom || tx.createdAt);
    if (Number.isFinite(+from) && tx.localDate < localReviewDate(from)) {
      due = new Date(from.getFullYear(), from.getMonth(), from.getDate(), hour, minute);
      if (+due <= +from) due.setDate(due.getDate() + 1);
    }
    const original = localReviewDate(due);
    const held = slots.deferred[original];
    const unsubmitted = held === 'offline';
    if (validExpenseDay(held)) {
      const [y,m,d] = held.split('-').map(Number);
      due = new Date(y,m-1,d,hour,minute);
    } else if (unsubmitted && +due <= +now && !slots.attempted.includes(original)) {
      due = new Date(now.getFullYear(),now.getMonth(),now.getDate(),hour,minute);
      if (+due <= +now) due.setDate(due.getDate()+1);
    }
    const at = +due;
    if (at < +now - walletReminderGrace || at > +now + 3 * 86400000) continue;
    const id = localReviewDate(due);
    if (next) {
      if (next.offline && !slots.attempted.includes(original) && !validExpenseDay(held)) {
        // Never move a pre-existing reservation merely because it is within
        // its grace interval when the device first goes offline.
        if (unsubmitted || at > +now) next.deferred[original] = 'offline';
      } else if (original !== id) next.deferred[original] = id;
    }
    counts?.set(id, (counts.get(id) || 0) + 1);
    reminders.set(id, Math.max(at, reminders.get(id) || 0));
  }
  return Array.from(reminders, ([id, at]) => ({ id, at })).sort((a, b) => a.at - b.at);
}

function deviceReminderDays(data, time, now, offline) {
  const slots = readReminderSlots();
  const next = { offline, deferred: {} };
  const days = planWalletReminders(data, time, now, null, slots, next);
  const attempted = offline ? slots.attempted : days.map(day => day.id);
  const json = JSON.stringify({ attempted, deferred: next.deferred });
  try {
    if (localStorage.getItem(reminderSlotsKey) !== json) localStorage.setItem(reminderSlotsKey, json);
  } catch { /* Do not block syncing if storage is full. */ }
  return days;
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
  if (response.headers?.get('Content-Type')?.includes('application/json')) return response.json();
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
  try { localStorage.removeItem(reminderSlotsKey); } catch { /* best effort */ }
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
        pushReport = undefined;
        renderDeliveryReport();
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
  if (typeof walletTour !== 'undefined' && walletTour.active) return;
  const prefs = readPushPreferences();
  if ((!prefs.enabled && !prefs.removePending) || !prefs.token) return;
  const reg = await walletWorker;
  if (!reg.active) return;
  if (navigator.onLine === false && prefs.enabled && !prefs.removePending && Notification.permission === 'granted') {
    const loaded = loadData();
    if (loaded.status === 'ok') deviceReminderDays(loaded.data, prefs.time, new Date(), true);
    pushedSnapshot = '';
    showWalletPushStatus('通知は未同期です。接続後に再試行します。');
    return;
  }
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
    pushReport = undefined;
    renderDeliveryReport();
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
  const loaded = loadData();
  if (loaded.status === 'corrupted' || loaded.status === 'recovered') throw new Error('データを確認してください。');
  const normalData = loaded.data;
  const days = deviceReminderDays(normalData, latestPrefs.time, new Date(), false);
  const json = subscription.toJSON();
  const snapshot = { subscription: { endpoint: json.endpoint, keys: json.keys }, days };
  const signature = JSON.stringify([prefs.token, snapshot]);
  if (signature !== pushedSnapshot) {
    showWalletPushStatus('通知を同期中です。');
    pushReport = await walletPushRequest('device?v=2', 'PUT', prefs.token, snapshot);
    pushedSnapshot = signature;
  } else if (!document.hidden && document.getElementById('wallet-delivery') && !demoMode) {
    // 状態の照会だけでは予約を書き換えない。旧 Worker は照会 API 非対応。
    try { pushReport = await walletPushRequest('status', 'POST', prefs.token); }
    catch { pushReport = undefined; }
  }
  renderDeliveryReport();
  showWalletPushStatus(pushReport ? '通知の設定を同期しました。' : '予約状況は未確認です。');
}

function clearPendingReviewRoute() {
  if (location.hash === reviewRoute) history.replaceState(history.state, '', location.pathname + location.search);
}

function enterPendingReview() {
  sessionSkipped.clear();
  if (!demoMode) history.replaceState(history.state, '', reviewRoute);
  clearUndoState();
  showPendingReview();
}

function hasWalletDraft() {
  return [...document.querySelectorAll('#app form input:not([type="radio"]):not([type="checkbox"]), #app form textarea')]
    .some(input => input.value !== input.defaultValue) ||
    !!document.querySelector('.edit-form, .expense-when[data-time-edited], #spend-form [aria-pressed="true"], #import-confirm-btn, #quick-sheet[open], .guide-dialog[open]:not(#wallet-release-dialog), #add-funds-dialog[open]');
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
        bindWalletReleaseUpdates(registration);
        return navigator.serviceWorker.ready;
      });
    walletWorker.then(syncWalletPush).catch(() => showWalletPushStatus('オフライン機能の準備ができませんでした。'));
    navigator.serviceWorker.addEventListener('message', event => {
      if (event.data !== 'open-wallet-review') return;
      if (hasWalletDraft() && !window.confirm('入力中の画面を閉じて、振り返りを開きますか？')) return;
      document.querySelector('.guide-dialog[open]')?.close();
      walletTour.stop();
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
      refreshWalletReleaseUpdates();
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
