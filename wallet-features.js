'use strict';

// 回答用の Google フォーム URL。空欄の間は準備中と表示する。
const FEEDBACK_FORM_URL = 'https://forms.gle/z5wSYhWrLRGLJiaX7';

let demoMode = false;
let activeMonth = '';
let homeDay = '';
let loadedPrimary = null;

// Icons use the same 24-unit grid in the tab bar, headings and action rows.
const walletPaths = {
  calendar: 'M4 5h16v16H4z M8 3v4m8-4v4M4 10h16M8 14h2m4 0h2m-8 3h2',
  star: 'M12 2.5 15 9l7 .8-5 4.8 1.3 7L12 18l-6.3 3.6 1.3-7-5-4.8L9 9Z',
  up: 'M5 15l7-7 7 7',
  down: 'M5 9l7 7 7-7',
  home: 'M20 8H5a2 2 0 0 1 0-4h13v4M3 6v12a2 2 0 0 0 2 2h15V8m0 4h-4a2 2 0 0 0 0 4h4',
  review: 'M4 4v16h17M9 15v-4m5 4V5m5 10V8',
  settings: 'M10 2h4l.6 2.4 2.2 1.3 2.4-.7 2 3.5-1.8 1.8v3.4l1.8 1.8-2 3.5-2.4-.7-2.2 1.3L14 22h-4l-.6-2.4-2.2-1.3-2.4.7-2-3.5 1.8-1.8v-3.4L2.8 8.5l2-3.5 2.4.7 2.2-1.3z M15.4 12a3.4 3.4 0 1 0-6.8 0 3.4 3.4 0 1 0 6.8 0',
  help: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0 M9 9a3 3 0 1 1 5 2.2c-1.4 1-2 1.2-2 2.8m0 3h.01',
  add: 'M5 12h14M12 5v14',
  pen: 'M4 16 16 4a2.83 2.83 0 0 1 4 4L8 20l-5 1z M14 6l4 4',
  bin: 'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7',
  tag: 'M3 3h9l10 10-9 9L3 12z M8 8h.01',
  bell: 'M5 10a7 7 0 1 1 14 0c0 4 2 5 2 7H3c0-2 2-3 2-7M10 21h4',
  motion: 'M2 6h14M5 12h17M2 18h14',
  feedback: 'M4 4h16a1 1 0 0 1 1 1v12H9l-6 4V5a1 1 0 0 1 1-1M8 9h8m-8 4h5',
  play: 'M6 3v18l14-9z',
  book: 'M12 6Q8 3 2 5v14q6-2 10 1 4-3 10-1V5q-6-2-10 1v14',
  install: 'M5 10H3v11h18V10h-2M12 15V2M7 7l5-5 5 5',
  data: 'M3 4h18v5H3zM5 9v12h14V9M10 13h4',
  update: 'M3 5v5h5M4 9a9 9 0 1 1 1 9M12 7v6l3 2',
  next: 'M9 5l7 7-7 7',
};

function walletIcon(name) {
  return `<svg class="wallet-icon" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="${walletPaths[name]}"/></svg>`;
}

function walletNavigation(current, pending = appData ? getPendingReviews(appData, new Date()).length : 0) {
  const tabs = [
    ['home', 'ホーム'],
    ['review', '振り返り'],
    ['settings', '設定'],
  ];
  return '<nav class="app-tabs" aria-label="画面の切り替え">' +
    tabs.map(([page, label]) => {
      const active = page === current;
      const badge = page === 'review' && pending
        ? `<span class="tab-count"><span class="sr-only">回答待ち</span>${pending}<span class="sr-only">件</span></span>` : '';
      return '<button type="button" class="app-tab' + (active ? ' app-tab--active' : '') +
        '" id="' + page + '-tab"' + (active ? ' aria-current="page"' : '') + '>' +
        '<span class="tab-symbol">' + walletIcon(page) + badge + '</span>' + label + '</button>';
    }).join('') + '</nav>';
}

// 入力済みの値だけを確認する。プログラムで設定した編集前の値は除く。
function walletHasChanges() {
  if (document.querySelector('#quick-sheet form[data-dirty], [data-interval-edited], [data-photo-edited]')) return true;
  const fields = document.querySelectorAll('#spend-form input, .edit-form input, .wallet-category-row input, #add-funds-dialog[open] input:not([type="radio"])');
  return [...fields].some(field => field.value !== field.defaultValue) ||
    !!document.querySelector('.expense-when[data-time-edited], #spend-form [aria-pressed="true"], .edit-form [aria-pressed="true"]:not([data-original]), #add-funds-dialog[open] input:checked');
}

function confirmWalletDiscard() {
  return !walletHasChanges() || window.confirm('入力中の内容を破棄して移動しますか？');
}

function bindWalletNavigation() {
  const screens = { 'home-tab': showHomeScreen, 'review-tab': showReviewScreen, 'settings-tab': showSettingsScreen };
  for (const [id, open] of Object.entries(screens)) {
    const tab = document.getElementById(id);
    tab?.addEventListener('click', () => {
      if (tab.hasAttribute('aria-current') || !confirmWalletDiscard()) return;
      // 月替わりのための自動再描画が保留中でも、明示した画面には移動できる。
      if (activeMonth !== getLocalYearMonth()) {
        resetWalletSession();
        showHomeScreen();
      }
      open();
    });
  }
}

// On phones, avoid covering the active editor when the keyboard shrinks the visual viewport.
function fitWalletKeyboard() {
  const view = window.visualViewport;
  const editing = document.activeElement?.matches('#app input:not([type=checkbox]):not([type=radio])');
  document.documentElement.classList.toggle('wallet-keyboard',
    !!editing && !!view && view.scale === 1 && window.innerHeight - view.height > 120);
}
if (typeof window !== 'undefined' && window.visualViewport) {
  window.visualViewport.addEventListener('resize', fitWalletKeyboard);
  document.addEventListener('focusin', fitWalletKeyboard);
  document.addEventListener('focusout', fitWalletKeyboard);
}

// 支出画面だけに履歴を1つ追加する。履歴には金額やメモを保存しない。
function beginSpendNavigation() {
  if (!history.state?.walletSpend) history.pushState({ walletSpend: true }, '');
}

function closeSpendScreen() {
  showHomeScreen();
  if (history.state?.walletSpend) history.back();
}

function onSpendHistoryChange() {
  if (history.state?.walletSpend || !document.querySelector('.spend-page') || walletTour.active) return;
  if (document.querySelector('dialog[open]') || !confirmWalletDiscard()) {
    beginSpendNavigation();
    return;
  }
  showHomeScreen();
}

function resetWalletSession() {
  clearUndoState();
  reviewSession = null;
  sessionSkipped.clear();
  pendingAnimation = null;
  isSubmitting = false;
  document.getElementById('storage-update-notice')?.remove();
}

function refreshWalletMonth() {
  if (walletTour.active) return false;
  const month = getLocalYearMonth();
  if (activeMonth === month && homeDay && homeDay !== expenseDay() &&
      document.querySelector('.home-page') && !document.querySelector('dialog[open], .edit-area:not([hidden])') &&
      !walletHasChanges()) {
    showHomeScreen();
    return true;
  }
  if (!activeMonth || activeMonth === month ||
      document.getElementById('import-confirm-btn')) return false;
  // 自動の月切り替えで下書きや入力中のダイアログを破棄しない。
  if (walletHasChanges() || document.querySelector('#quick-sheet[open], #add-funds-dialog[open]')) return true;
  resetWalletSession();
  if (demoMode) startWalletDemo();
  else if (appData) showHomeScreen();
  else activeMonth = month;
  return true;
}

function previousWalletMonth(data, date) {
  const month = getLocalYearMonth(date);
  const prior = (data?.periods || []).reduce((latest, period) => {
    if (period.historyOnly || period.yearMonth >= month || (latest && period.yearMonth <= latest.yearMonth)) return latest;
    return period;
  }, null);
  if (!prior) return null;
  const balance = calcBalance(data, prior.id);
  return {
    month: prior.yearMonth,
    balance,
    maximum: Number.isSafeInteger(balance) ? Math.max(0, balance) : 0,
  };
}

function getCarryoverAmount(previous, selection) {
  if (!previous || previous.maximum === 0 || selection.mode === 'none') return 0;
  if (selection.mode === 'full') return previous.maximum;
  if (selection.mode !== 'partial') return null;
  const raw = normalizeInput(selection.amount);
  const value = /^\d+$/.test(raw) ? Number(raw) : NaN;
  return Number.isSafeInteger(value) && value > 0 && value <= previous.maximum ? value : null;
}

function unfundedSpend(data, month) {
  const archive = data.periods.find(p => p.historyOnly && p.yearMonth === month);
  return archive ? data.transactions.reduce((sum, tx) =>
    !tx.deletedAt && tx.periodId === archive.id ? sum + tx.amount : sum, 0) : 0;
}

function prepareMonthlyBudget(data, date, opening, selection) {
  const month = getLocalYearMonth(date);
  if (getCurrentPeriod(data, date)) return { ok: false, error: 'この月の予算はすでに設定されています。' };
  if (data.periods.some(period => !period.historyOnly && period.yearMonth > month)) {
    return { ok: false, error: 'この月より新しい予算が保存されています。端末の日付を確認してください。' };
  }
  const carryover = getCarryoverAmount(previousWalletMonth(data, date), selection);
  if (carryover === null) return { ok: false, error: '繰り越し方法を選び、一部の場合は残高以内の金額を入力してください。' };
  if (!Number.isSafeInteger(opening + carryover)) {
    return { ok: false, error: '予算と繰り越しの合計金額が大きすぎます。' };
  }
  const spent = unfundedSpend(data, month);
  if (opening + carryover < spent) {
    return { ok: false, error: '今月の記録済み支出（' + formatCurrency(spent) + '円）を下回る金額は設定できません。' };
  }
  data.settings.monthlyBudget = opening;
  data.appVersion = APP_VERSION;
  const archive = data.periods.find(p => p.historyOnly && p.yearMonth === month);
  if (archive) {
    archive.opening = opening;
    delete archive.historyOnly;
  }
  const period = ensurePeriod(data, date, opening);
  period.carryover = carryover;
  period.carryMode = carryover ? selection.mode : 'none';
  if (period.carryMode === 'partial') period.carryLimit = carryover;
  return { ok: true };
}

function readCarryover() {
  return {
    mode: document.querySelector('input[name="carryover"]:checked')?.value,
    amount: document.getElementById('carryover-amount')?.value || '',
  };
}

function bindCarryover(budgetInput) {
  const prior = previousWalletMonth(appData, new Date());
  const spent = unfundedSpend(appData, getLocalYearMonth());
  if (spent) {
    const note = document.createElement('p');
    note.textContent = '今月の記録済み支出 ' + formatCurrency(spent) + '円を差し引きます。';
    budgetInput.before(note);
  }
  if (!prior?.maximum) return;
  const group = document.getElementById('rollover-fields');
  group.innerHTML = `
    <fieldset class="wallet-rollover">
      <legend>残高の繰り越し</legend>
      <p id="previous-balance"></p>
      <label><input type="radio" name="carryover" value="full">全額繰り越す</label>
      <label><input type="radio" name="carryover" value="partial">一部を繰り越す</label>
      <label><input type="radio" name="carryover" value="none">繰り越さない</label>
      <div id="carryover-partial" hidden>
        <label for="carryover-amount" class="field__label">繰り越す金額（円）</label>
        <input class="field__input" id="carryover-amount" type="text" inputmode="numeric" autocomplete="off" disabled>
      </div>
      <p>過去の記録で繰り越し額が変わるときは、保存前に確認できます。</p>
      <output id="budget-preview" aria-live="polite"></output>
    </fieldset>`;
  document.getElementById('previous-balance').textContent =
    prior.month + 'の残高 ' + formatCurrency(prior.balance) + ' 円';
  const partial = document.getElementById('carryover-partial');
  const amount = document.getElementById('carryover-amount');
  function updatePreview() {
    const selection = readCarryover();
    partial.hidden = selection.mode !== 'partial';
    amount.disabled = partial.hidden;
    const budget = validateAmount(budgetInput.value);
    const carryover = getCarryoverAmount(prior, selection);
    const yen = value => value === null ? '—' : formatCurrency(value) + ' 円';
    const total = budget.ok && carryover !== null && Number.isSafeInteger(budget.value + carryover)
      ? budget.value + carryover - spent : null;
    document.getElementById('budget-preview').textContent =
      '今月入れる金額 ' + yen(budget.ok ? budget.value : null) +
      '\n繰り越す金額 ' + yen(carryover) + '\n利用できる合計 ' + yen(total);
  }
  group.addEventListener('input', updatePreview);
  budgetInput.addEventListener('input', updatePreview);
  return updatePreview;
}

function latestWalletPeriod(data) {
  return data.periods.reduce((latest, period) =>
    !latest || period.yearMonth > latest.yearMonth ? period : latest, null);
}

function walletMonthLabel(month) {
  const [year, number] = month.split('-');
  return Number(year) + '年' + Number(number) + '月';
}

function fillWalletMonths(select, selected) {
  const periods = [...(appData?.periods || [])].sort((a, b) => b.yearMonth.localeCompare(a.yearMonth));
  select.replaceChildren(...periods.map(period => new Option(walletMonthLabel(period.yearMonth) + (period.historyOnly ? '（予算未設定）' : ''), period.id)));
  if (selected) select.value = selected;
}

function getFeedbackUrl() {
  try {
    const url = new URL(FEEDBACK_FORM_URL);
    const googleForm = (url.hostname === 'docs.google.com' && url.pathname.startsWith('/forms/')) ||
      url.hostname === 'forms.gle';
    if (url.protocol !== 'https:' || !googleForm || url.username || url.password || url.port) return null;
    return url.origin + url.pathname;
  } catch {
    return null;
  }
}

function showSettingsScreen() {
  if (refreshWalletMonth()) return;
  activeMonth = getLocalYearMonth();
  clearUndoState();
  const period = appData && getCurrentPeriod(appData);
  renderScreen(`
    <div class="page wallet-settings" role="main">
      <header class="app-header">
        <h1 class="app-header__title" tabindex="-1">設定</h1>
        ${walletNavigation('settings')}
      </header>
      <div class="container wallet-settings-grid">
        <h2>お金の管理</h2>
        <details class="settings-fold">
          <summary id="budget-settings-title">${walletIcon('home')}予算管理<span>${period ? formatCurrency(period.opening) + '円' : '未設定'}</span></summary>
          <div class="settings-section">
            ${period ? `
              <dl class="wallet-budget-data">
                <dt>今月の予算</dt><dd>${formatCurrency(period.opening)} 円</dd>
                <dt>繰り越した残高</dt><dd>${formatCurrency(period.carryover)} 円</dd>
                <dt>追加した自由費</dt><dd>${formatCurrency(period.added)} 円</dd>
                <dt>今月利用できる合計</dt><dd>${formatCurrency(period.opening + period.carryover + period.added)} 円</dd>
              </dl>
              <p>次の月の予算設定で、残高をいくら繰り越すか選べます。</p>
            ` : '<button class="btn btn--outline" type="button" id="open-budget-setup">財布にお金を入れる</button>'}
          </div>
        </details>
        <details class="settings-fold" id="wallet-category-settings">
          <summary id="wallet-category-title">${walletIcon('tag')}カテゴリー管理<span></span></summary>
          <div class="settings-section">
            <form class="wallet-category-row" id="wallet-category-add" novalidate>
              <label class="field__label" for="wallet-category-name">新しいカテゴリー名</label>
              <div class="wallet-category-name">
                <input class="field__input" type="text" id="wallet-category-name" maxlength="80" autocomplete="off">
                <button class="btn btn--outline" type="submit">追加</button>
              </div>
              ${intervalPicker(null,"全体設定に従う")}
            </form>
            <p id="wallet-category-status" class="settings-message" role="status"></p>
            <ul id="wallet-category-list" class="wallet-category-list"></ul>
            <button class="btn btn--outline" type="button" data-category-action="reset">初期カテゴリーに戻す</button>
          </div>
        </details>
        <details class="settings-fold" id="entry-options">
          <summary>${walletIcon('pen')}記録の設定</summary>
          <div class="settings-section">
            <label class="setting-row">よく使う支出を表示<input type="checkbox" data-entry="quick"></label>
            <button type="button" class="setting-row" id="entry-manage">お気に入りを管理</button>
            <label class="setting-row">入力候補を表示<input type="checkbox" data-entry="suggestions"></label>
            <label class="setting-row">金額の入力補助を表示<input type="checkbox" data-entry="amounts"></label>
          </div>
        </details>
        <h2>振り返り・通知と表示</h2>
        ${timingSettings()}
        <details class="settings-fold" id="notification-settings">
          <summary>${walletIcon('bell')}振り返り通知<span id="notification-state"></span></summary>
          <div class="settings-section wallet-pwa-panel" id="wallet-pwa-settings"></div>
        </details>
        <label class="setting-row">${walletIcon('motion')}動きを減らす<input type="checkbox" id="reduce-motion-toggle"></label>
        <h2>サポート</h2>
        <div class="guide-settings"></div>
        <button class="setting-row" type="button" id="settings-tutorial">${walletIcon('play')}チュートリアルをもう一度見る</button>
        ${walletStandalone() ? '' : `<button class="setting-row" type="button" id="wallet-install-help" aria-haspopup="dialog">${walletIcon('install')}ホーム画面への追加方法</button>`}
        <details class="settings-fold">
          <summary>${walletIcon('feedback')}ご意見・改善提案</summary>
          <p class="settings-section" id="feedback-state"></p>
        </details>
        <h2>その他</h2>
        <button class="setting-row" type="button" id="settings-demo">${walletIcon('play')}${demoMode ? 'デモを初期状態に戻す' : 'デモモードを試す'}</button>
        ${demoMode ? '' : `
          <details class="settings-fold">
            <summary id="data-settings-title">${walletIcon('data')}データ管理</summary>
            <div class="settings-section">
              <p>JSONはバックアップ用、CSVは集計用です。写真はこの端末だけに保存され、どちらにも含まれません。</p><p id="photo-usage"></p>
              <div class="settings-actions">
                <button class="btn btn--outline" type="button" id="export-json-btn" ${appData ? '' : 'disabled'}>JSONを書き出す</button>
                <button class="btn btn--outline" type="button" id="import-json-btn">JSONを読み込む</button>
                <input type="file" id="import-json-input" accept="application/json,.json" hidden>
              </div>
              ${appData ? `
                <form id="csv-form">
                  <label class="field__label" for="csv-scope">CSVの出力範囲</label>
                  <select class="field__input" id="csv-scope">
                    <option value="current">今月のデータ</option>
                    <option value="month">指定した月のデータ</option>
                    <option value="all">すべての月のデータ</option>
                  </select>
                  <div id="csv-month-field" hidden>
                    <label class="field__label" for="csv-month">対象年月</label>
                    <select class="field__input" id="csv-month" disabled></select>
                  </div>
                  <button class="btn btn--outline" type="submit">CSVを書き出す</button>
                </form>
                <button class="btn btn--danger" type="button" id="reset-step1-btn">全データを削除</button>
                <div class="confirm-box" id="confirm-box" role="group" aria-label="全データの削除を確認" hidden>
                  <p class="confirm-box__text">保存した全月の予算、支出履歴、写真、振り返りが消えます。この操作は元に戻せません。必要なデータは先にJSONでバックアップしてください。</p>
                  <p class="field__error" role="alert" id="reset-error" hidden></p>
                  <div class="btn-group">
                    <button class="btn btn--outline" type="button" id="reset-cancel-btn">キャンセル</button>
                    <button class="btn btn--danger" type="button" id="reset-confirm-btn">全データを削除する</button>
                  </div>
                </div>` : ''}
            </div>
          </details>`}
        <button class="setting-row" id="wallet-release-history" type="button" aria-haspopup="dialog">
          ${walletIcon('update')}アップデート履歴<span>Ver. ${APP_VERSION}</span>
        </button>
        <p id="settings-message" class="settings-message" role="status"></p>
      </div>
    </div>`);
  bindWalletNavigation();
  bindWalletSettings();
  document.querySelector('.wallet-settings h1').focus();
}

function bindWalletSettings() {
  bindTimingSettings();
  photoUsage();
  bindEntrySettings();
  document.getElementById('open-budget-setup')?.addEventListener('click', () => {
    if (!confirmWalletDiscard()) return;
    showHomeScreen();
    document.getElementById('open-add-funds').click();
  });
  document.getElementById('settings-demo').addEventListener('click', () => { if (confirmWalletDiscard()) startWalletDemo(); });
  document.getElementById('settings-tutorial').addEventListener('click', () => walletTour.start());
  const installHelp = document.getElementById('wallet-install-help');
  installHelp?.addEventListener('click', () => openWalletInstallGuide(installHelp));
  bindWalletCategorySettings();
  const history = document.getElementById('wallet-release-history');
  history.addEventListener('click', () => openWalletReleaseDialog('history'));
  document.getElementById('export-json-btn')?.addEventListener('click', handleExportJson);
  const file = document.getElementById('import-json-input');
  file?.addEventListener('change', handleImportFile);
  document.getElementById('import-json-btn')?.addEventListener('click', () => file.click());
  document.getElementById('reset-step1-btn')?.addEventListener('click', handleResetStep1);
  document.getElementById('reset-confirm-btn')?.addEventListener('click', handleResetStep2Confirm);
  document.getElementById('reset-cancel-btn')?.addEventListener('click', handleResetStep2Cancel);
  const motion = document.getElementById('reduce-motion-toggle');
  if (motion) {
    motion.checked = !!appData.settings.reduceMotion;
    motion.addEventListener('change', () => {
      const previous = appData.settings.reduceMotion;
      appData.settings.reduceMotion = motion.checked;
      const saved = saveData(appData);
      if (!saved.ok) {
        appData.settings.reduceMotion = previous;
        motion.checked = !!previous;
        showSettingsMessage(saved.error, true);
      }
      getAppRoot().classList.toggle('still', motion.checked);
    });
  }

  const feedback = document.getElementById('feedback-state');
  const url = getFeedbackUrl();
  if (url) {
    const link = document.createElement('a');
    link.href = url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.className = 'btn btn--outline';
    link.textContent = 'Googleフォームを開く（別タブ）';
    feedback.appendChild(link);
  } else {
    feedback.textContent = 'ご意見フォームは準備中です。';
  }
  bindCsvExport();
  renderPwaSettings();
}

function downloadWalletFile(content, type, filename) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

function csvField(value) {
  let text = String(value ?? '');
  if (typeof value !== 'number' && /^(?:[\t\r\n]|[\s\u200B-\u200F\u2060]*[=+\-@＝＋－＠])/.test(text)) {
    text = "'" + text;
  }
  return '"' + text.replace(/"/g, '""') + '"';
}

function walletCsv(data, periodIds) {
  const periods = new Map(data.periods.map(period => [period.id, period.yearMonth]));
  const labels = { 1: '満足していない', 2: 'どちらともいえない', 3: '満足している' };
  const rows = [['支出日', '支出・記録時刻', '支出金額', 'カテゴリー', 'メモ', '満足度', '満足度の回答状況', '満足度の回答日時', '対象年月', '時刻の種類', '記録日時',
    '設定日数（0は対象外）', '初回予定日', '初回購入判断', '初回購入判断日時', '購入判断', '最終購入判断日時',
    '再評価予定日', '延期回数', '初回購入判断時の内容あり', '初回購入判断時の写真あり']];
  data.transactions.forEach(tx => {
    if (tx.deletedAt != null || (periodIds && !periodIds.has(tx.periodId))) return;
    const time = reviewTime(tx)?.time || '';
    const sat = getSatisfactionObj(tx);
    const answered = sat.status === 'forgotten' || (sat.status === 'answered' && Object.hasOwn(labels, sat.value));
    const decision = tx.decision;
    const first = decision?.history[0];
    rows.push([tx.localDate, time, tx.amount, walletCategoryName(data, tx), tx.memo,
      sat.status === 'forgotten' ? '覚えていない' : answered ? labels[sat.value] : '', answered ? '回答済み' : '未回答',
      answered ? sat.answeredAt : '', periods.get(tx.periodId) || tx.localDate?.slice(0, 7), reviewTime(tx)?.label || '', tx.createdAt || '',
      tx.reviewDays ?? 1, initialDue(tx), first && decisionNames[first.value], first?.at,
      decisionNames[decisionState(tx)], decision?.at, decision?.next, decision?.postponements ?? 0,
      first?.memoPresent, first?.photoPresent]);
  });
  return '\uFEFF' + rows.map(row => row.map(csvField).join(',')).join('\r\n') + '\r\n';
}

function bindCsvExport() {
  const form = document.getElementById('csv-form');
  if (!form) return;
  const scope = document.getElementById('csv-scope');
  const month = document.getElementById('csv-month');
  fillWalletMonths(month, getCurrentPeriod(appData)?.id);
  scope.addEventListener('change', () => {
    month.disabled = scope.value !== 'month';
    document.getElementById('csv-month-field').hidden = month.disabled;
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (demoMode || refreshWalletMonth()) return;
    const period = scope.value === 'month' ? month.value : getCurrentPeriod(appData)?.id;
    const ids = scope.value === 'all' ? null : new Set(period ? [period] : []);
    downloadWalletFile(walletCsv(appData, ids), 'text/csv;charset=utf-8', 'visual-wallet-expenses.csv');
    showSettingsMessage('CSVを書き出しました。');
  });
}

function createWalletDemo(now) {
  const data = createDefaultData();
  data.settings.monthlyBudget = 11750;
  const period = ensurePeriod(data, now, 11750);
  data.settings.entry = { favorites: [
    { memo: '飲み物', categoryId: 'essential', amount: 150 },
    { memo: '昼食', categoryId: 'essential', amount: 500 },
    { memo: 'バス代', categoryId: 'essential', amount: 250 },
  ] };
  const examples = [
    [150,'essential','コンビニで飲み物'],
    [1200,'memory','友達との食事',3,'same'],
    [450,'fun','コンビニのスイーツ',3,'skip'],
    [1500,'invest','英語の参考書',2,'unsure'],
    [800,'fun','雑貨',1,'skip'],
    [500,'essential','交通費',1,'same'],
    [500,'fun',''],
  ];
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const sampleTime = Math.max(monthStart.getTime(), now.getTime() - 4 * 86400000);
  data.transactions = examples.map(([amount, categoryId, memo, rating, decision], index) => {
    const occurred = new Date(Math.min(now.getTime(), sampleTime + index * 3600000));
    const tx = createTransaction(period.id, amount, categoryId, memo, occurred);
    tx.practiceReady = true;
    tx.eligibleAt = now.toISOString();
    if (decision) {
      const next = decision === 'unsure' ? calendarPlus(expenseDay(now),7) : null;
      return withDecision(tx,{value:decision,rating,next,source:'demo'},now);
    }
    return tx;
  });
  return data;
}

function startWalletDemo() {
  const demo = createWalletDemo(new Date());
  demo.settings.reduceMotion = !!appData?.settings.reduceMotion;
  enterWalletDemo(demo);
}

function enterWalletDemo(data) {
  demoPhotos.clear();
  clearPendingReviewRoute();
  resetWalletSession();
  demoMode = true;
  appData = data;
  showHomeScreen();
}

function addDemoBanner() {
  const banner = document.createElement('aside');
  banner.className = 'wallet-demo-banner';
  banner.innerHTML = '<strong>デモモード</strong><button class="btn btn--outline" type="button">通常モードに戻る</button>';
  banner.querySelector('button').addEventListener('click', () => {
    if (!confirmWalletDiscard()) return;
    resetWalletSession();
    demoPhotos.clear();
    demoMode = false;
    init();
  });
  getAppRoot().prepend(banner);
}

function walletFundsDialog(unfunded) {
  return `
    <dialog class="modal wallet-funds-dialog" id="add-funds-dialog" aria-labelledby="add-funds-title">
      <form id="add-funds-form" novalidate>
        <h2 id="add-funds-title">${unfunded ? '財布にお金を入れる' : '自由費を追加'}</h2>
        ${unfunded ? `
          <p class="funds-intro">今月、自由に使える金額を入力します。</p>
          <p class="funds-saving">貯金する分は先に引いておきましょう。</p>
        ` : `
        <dl class="wallet-budget-data">
          <dt>追加前の残高</dt><dd id="funds-before"></dd>
          <dt>追加後の残高</dt><dd><output id="funds-after" for="add-funds-input" aria-live="polite">—</output></dd>
        </dl>`}
        <div class="field">
          <label class="field__label" for="add-funds-input">${unfunded ? '今月入れる金額' : '追加する金額'}（円）</label>
          <input class="field__input" id="add-funds-input" inputmode="numeric" autocomplete="off"
            aria-describedby="add-funds-error" autofocus>
        </div>
        ${unfunded ? '<div id="rollover-fields"></div>' : ''}
        <p class="field__error" id="add-funds-error" role="alert" hidden></p>
        <div class="btn-group">
          <button class="btn btn--outline" id="cancel-add-funds" type="button">キャンセル</button>
          <button class="btn btn--primary" id="confirm-add-funds" type="submit">${unfunded ? '財布に追加する' : '追加を確定'}</button>
        </div>
      </form>
    </dialog>`;
}

function walletFundsAmount(data, period, input) {
  const result = validateAmount(input);
  if (!result.ok) return result;
  if (!Number.isSafeInteger(period.opening + period.carryover + period.added + result.value)) {
    return { ok: false, error: '追加後の合計金額が大きすぎます。' };
  }
  return { ...result, balance: calcBalance(data, period.id) + result.value };
}

function bindWalletFunds() {
  const dialog = document.getElementById('add-funds-dialog');
  const launcher = document.getElementById('open-add-funds');
  const form = document.getElementById('add-funds-form');
  const input = document.getElementById('add-funds-input');
  const error = document.getElementById('add-funds-error');
  const confirm = document.getElementById('confirm-add-funds');
  const after = document.getElementById('funds-after');
  const yen = amount => formatCurrency(amount) + ' 円';
  const period = getCurrentPeriod(appData);
  const preview = !period && bindCarryover(input);
  let opening = 0;
  launcher.addEventListener('click', () => {
    if (dialog.open || !confirmWalletDiscard() || refreshWalletMonth()) return;
    opening++;
    form.reset();
    error.hidden = true;
    confirm.disabled = false;
    if (period) {
      document.getElementById('funds-before').textContent = yen(calcBalance(appData, period.id));
      after.value = '—';
    } else {
      preview?.();
    }
    dialog.showModal();
  });
  form.addEventListener('input', () => {
    error.hidden = true;
    if (!period) return;
    const amount = walletFundsAmount(appData, period, input.value);
    after.value = amount.ok ? yen(amount.balance) : '—';
  });
  dialog.querySelector('#cancel-add-funds').addEventListener('click', () => dialog.close());
  function fail(message) {
    error.textContent = message;
    error.hidden = false;
    error.scrollIntoView({ block: 'nearest' });
    confirm.disabled = false;
  }
  function submit(ticket) {
    if (!dialog.isConnected || !dialog.open || opening !== ticket) return;
    if (activeMonth !== getLocalYearMonth()) return fail('月が替わりました。キャンセルして、今月の金額を入力し直してください。');
    const now = new Date();
    if (getCurrentPeriod(appData, now) !== period) {
      dialog.close();
      return;
    }
    const amount = period ? walletFundsAmount(appData, period, input.value) : validateAmount(input.value);
    if (!amount.ok) return fail(amount.error);
    // Commit a single snapshot so cancellation and save errors cannot partially
    // apply a carryover or turn an opening amount into a second deposit.
    const next = JSON.parse(JSON.stringify(appData));
    if (period) {
      getCurrentPeriod(next, now).added += amount.value;
    } else {
      const budget = prepareMonthlyBudget(next, now, amount.value, readCarryover());
      if (!budget.ok) return fail(budget.error);
    }
    const saved = saveData(next);
    if (!saved.ok) return fail(saved.error);
    appData = next;
    dialog.close();
    showHomeScreen();
  }
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (!dialog.open || confirm.disabled) return;
    confirm.disabled = true;
    const ticket = opening;
    if (!demoMode && navigator.locks?.request) {
      navigator.locks.request(STORAGE_KEY + '.monthly-budget', () => submit(ticket))
        .catch(() => { if (opening === ticket) fail('金額を保存できませんでした。'); });
    } else submit(ticket);
  });
}
