'use strict';

const walletReleaseGroups = [
  ['features', '＋', '新機能'],
  ['improvements', '↗', '機能改善'],
  ['fixes', '✓', '不具合の修正'],
];
const walletUpdateIcon = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M20 7v5h-5m5 0a8 8 0 1 0-2 5.3" stroke-linecap="round" stroke-linejoin="round"/></svg>';
let walletReleaseRegistration;
let walletReleaseTarget;
let walletReleaseDialog;
let walletReleaseDialogMode;
let walletInstalledHistory;
let walletUpdateBanner;
let walletUpdateTimer;
let walletUpdateAttempt;
let walletUpdateMessage = '';
let walletReleaseQuery = 0;
const walletWorkerHistories = new WeakMap();

function compareWalletVersions(left, right) {
  const a = left.split('.').map(Number);
  const b = right.split('.').map(Number);
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

function validWalletReleaseHistory(history) {
  return Array.isArray(history) && history.length > 0 && history.every((release, index) =>
    release && typeof release.version === 'string' && /^\d+\.\d+\.\d+$/.test(release.version) &&
    (!index || compareWalletVersions(history[index - 1].version, release.version) > 0) &&
    typeof release.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(release.date) &&
    walletReleaseGroups.every(([key]) => Array.isArray(release[key]) &&
      release[key].every(text => typeof text === 'string' && text.trim())));
}

function walletReleasesSince(history, currentVersion) {
  return history.filter(release => compareWalletVersions(release.version, currentVersion) > 0);
}

function readWalletWorkerHistory(worker) {
  if (walletWorkerHistories.has(worker)) return walletWorkerHistories.get(worker);
  const result = new Promise(resolve => {
    const channel = new MessageChannel();
    const finish = value => {
      clearTimeout(timer);
      channel.port1.close();
      resolve(validWalletReleaseHistory(value) ? value : null);
    };
    const timer = setTimeout(() => finish(null), 2000);
    channel.port1.onmessage = event => finish(event.data);
    try { worker.postMessage('wallet-release-history', [channel.port2]); }
    catch { finish(null); }
  });
  walletWorkerHistories.set(worker, result);
  result.then(history => { if (!history) walletWorkerHistories.delete(worker); });
  return result;
}

function walletCandidateWorker() {
  if (!navigator.serviceWorker.controller) return null;
  return walletReleaseRegistration?.waiting || navigator.serviceWorker.controller;
}

async function refreshWalletReleaseUpdates() {
  const query = ++walletReleaseQuery;
  const worker = walletCandidateWorker();
  const history = worker && await readWalletWorkerHistory(worker);
  if (query !== walletReleaseQuery || worker !== walletCandidateWorker()) return;
  const next = history && compareWalletVersions(history[0].version, APP_VERSION) > 0
    ? { worker, history } : null;
  if (next?.worker === walletReleaseTarget?.worker) return;
  walletReleaseTarget = next;
  if (next) showWalletUpdateBanner();
  if (walletUpdateBanner) walletUpdateBanner.hidden = !next;
  if (walletReleaseDialog?.open) renderWalletReleaseDialog();
  renderWalletUpdateState();
}

function bindWalletReleaseUpdates(registration) {
  walletReleaseRegistration = registration;
  refreshWalletReleaseUpdates();
  registration.addEventListener('updatefound', () => {
    registration.installing?.addEventListener('statechange', refreshWalletReleaseUpdates);
  });
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (walletUpdateAttempt?.worker === navigator.serviceWorker.controller) {
      finishWalletUpdateAttempt();
      if (hasWalletDraft()) {
        walletUpdateMessage = '入力中の内容を保存するか、入力画面を閉じてから更新してください。';
        renderWalletUpdateState();
      } else location.reload();
    }
    refreshWalletReleaseUpdates();
  });
}

function showWalletUpdateBanner() {
  if (walletUpdateBanner) return;
  const banner = document.createElement('section');
  banner.id = 'wallet-update';
  banner.className = 'wallet-update';
  banner.setAttribute('aria-label', 'アプリの更新');
  banner.innerHTML = `
    <div class="wallet-update-copy">
      ${walletUpdateIcon}
      <div>
        <p class="wallet-update-title" role="status">新しいバージョンがあります</p>
        <button class="wallet-update-link" type="button" aria-haspopup="dialog">更新内容を見る</button>
      </div>
    </div>
    <button class="btn btn--primary wallet-update-button" type="button">更新する</button>
    <p class="wallet-update-status" role="status"></p>`;
  banner.querySelector('.wallet-update-link').addEventListener('click', () => openWalletReleaseDialog('update'));
  banner.querySelector('.wallet-update-button').addEventListener('click', startWalletUpdate);
  document.body.prepend(banner);
  walletUpdateBanner = banner;
}

function renderWalletUpdateState() {
  const updating = Boolean(walletUpdateAttempt);
  if (walletUpdateBanner) {
    const button = walletUpdateBanner.querySelector('.wallet-update-button');
    button.disabled = updating;
    button.textContent = updating ? '更新しています…' : '更新する';
    walletUpdateBanner.querySelector('.wallet-update-status').textContent = walletUpdateMessage;
  }
  if (walletReleaseDialog?.open && walletReleaseDialogMode === 'update') {
    const button = walletReleaseDialog.querySelector('.wallet-release-apply');
    button.hidden = !walletReleaseTarget;
    button.disabled = updating;
    button.textContent = updating ? '更新しています…' : '今すぐ更新する';
    walletReleaseDialog.querySelector('.wallet-release-status').textContent = walletUpdateMessage;
  }
}

function finishWalletUpdateAttempt() {
  clearTimeout(walletUpdateTimer);
  walletUpdateAttempt = null;
}

function startWalletUpdate() {
  if (walletUpdateAttempt || !walletReleaseTarget) return;
  if (hasWalletDraft()) {
    walletUpdateMessage = '入力中の内容を保存するか、入力画面を閉じてから更新してください。';
    renderWalletUpdateState();
    return;
  }
  const { worker } = walletReleaseTarget;
  if (worker !== walletCandidateWorker()) {
    walletUpdateMessage = '更新が切り替わりました。更新内容を確認してから、もう一度お試しください。';
    renderWalletUpdateState();
    refreshWalletReleaseUpdates();
    return;
  }
  if (worker === navigator.serviceWorker.controller) {
    location.reload();
    return;
  }
  walletUpdateMessage = '';
  walletUpdateAttempt = walletReleaseTarget;
  renderWalletUpdateState();
  const retry = () => {
    finishWalletUpdateAttempt();
    walletUpdateMessage = '更新できませんでした。「更新する」からもう一度お試しください。';
    renderWalletUpdateState();
  };
  walletUpdateTimer = setTimeout(retry, 10000);
  try { worker.postMessage('activate-wallet-update'); }
  catch { retry(); }
}

function renderWalletReleaseEntry(release, open) {
  return `
    <details class="wallet-release-entry"${open ? ' open' : ''}>
      <summary><strong>v${release.version}</strong><time datetime="${release.date}">${release.date}</time></summary>
      ${walletReleaseGroups.map(([key, icon, label]) => `
        <section class="wallet-release-group">
          <h3><span aria-hidden="true">${icon}</span> ${label}</h3>
          ${release[key].length ? '<ul>' + release[key].map(text => '<li>' + escapeWalletHtml(text) + '</li>').join('') + '</ul>'
            : '<p>該当なし</p>'}
        </section>`).join('')}
    </details>`;
}

function renderWalletReleaseDialog() {
  const update = walletReleaseDialogMode === 'update';
  const target = walletReleaseTarget?.history;
  const history = update ? (target ? walletReleasesSince(target, APP_VERSION) : []) : (target || walletInstalledHistory || []);
  const latest = target?.[0].version || APP_VERSION;
  const meta = walletReleaseDialog.querySelector('.wallet-release-meta');
  meta.innerHTML = `
    <dt>現在利用しているバージョン</dt><dd>v${APP_VERSION}</dd>
    <dt>${update ? '更新後のバージョン' : '最新バージョン（確認済み）'}</dt><dd>${update && !target ? '—' : 'v' + latest}</dd>
    ${update && target ? '<dt>リリース日</dt><dd>' + target[0].date + '</dd>' : ''}`;
  walletReleaseDialog.querySelector('.wallet-release-entries').innerHTML = history.length
    ? history.map((release, index) => renderWalletReleaseEntry(release, update || index === 0)).join('')
    : '<p>' + (update ? '現在確認済みの更新はありません。' :
      walletInstalledHistory === undefined ? '履歴を読み込んでいます…' : '履歴を読み込めませんでした。') + '</p>';
}

function openWalletReleaseDialog(mode) {
  if (document.querySelector('dialog[open]') || document.getElementById('import-confirm-btn')) return;
  if (mode === 'update' && !walletReleaseTarget) return;
  if (!walletReleaseDialog) {
    const dialog = document.createElement('dialog');
    dialog.id = 'wallet-release-dialog';
    dialog.className = 'guide-dialog wallet-release-dialog';
    dialog.setAttribute('aria-labelledby', 'wallet-release-title');
    dialog.innerHTML = `
      <div class="guide-panel">
        <header class="guide-header">
          <h2 id="wallet-release-title"></h2>
          <button class="btn btn--outline wallet-release-close" type="button" autofocus>閉じる</button>
        </header>
        <div class="guide-content">
          <dl class="wallet-release-meta"></dl>
          <div class="wallet-release-entries"></div>
        </div>
        <footer class="wallet-release-footer">
          <div class="wallet-release-actions">
            <button class="btn btn--primary wallet-release-apply" type="button">今すぐ更新する</button>
            <button class="btn btn--outline wallet-release-later" type="button">あとで更新する</button>
          </div>
          <p class="wallet-release-status" role="status"></p>
        </footer>
      </div>`;
    dialog.querySelector('.wallet-release-close').addEventListener('click', () => dialog.close());
    dialog.querySelector('.wallet-release-later').addEventListener('click', () => dialog.close());
    dialog.querySelector('.wallet-release-apply').addEventListener('click', startWalletUpdate);
    document.body.appendChild(dialog);
    walletReleaseDialog = dialog;
  }
  walletReleaseDialogMode = mode;
  walletReleaseDialog.querySelector('h2').textContent = mode === 'update' ? 'アップデートのお知らせ' : 'アップデート履歴';
  walletReleaseDialog.querySelector('footer').hidden = mode !== 'update';
  renderWalletReleaseDialog();
  walletReleaseDialog.showModal();
  renderWalletUpdateState();

  if (mode === 'history' && !walletInstalledHistory?.length) {
    fetch('./releases.json').then(response => response.ok ? response.json() : null).then(history => {
      walletInstalledHistory = validWalletReleaseHistory(history) ?
        history.filter(release => compareWalletVersions(release.version, APP_VERSION) <= 0) : [];
    }).catch(() => { walletInstalledHistory = []; }).finally(() => {
      if (walletReleaseDialog.open && walletReleaseDialogMode === 'history') renderWalletReleaseDialog();
    });
  }
}
