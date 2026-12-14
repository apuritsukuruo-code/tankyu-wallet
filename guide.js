(() => {
  'use strict';

  const seenKey = 'visualWallet.guide.seen';
  const pwaSeenKey = 'visualWallet.guide.pwa.v1';
  const originalSteps = [
    ['予算設定画面', 'まず、今月自由に使える金額を設定します', 'budget', 560, '今月の予算を入力する画面'],
    ['ホーム画面', '設定した予算と現在の残高を確認できます。必要なときはホームから自由費を追加できます。', 'home', 645, '残高10,000円と1万円札が表示されたホーム画面'],
    ['支出記録画面', '使った金額・カテゴリー・メモを入力して支出を記録します', 'expense', 616, '500円の支出に「楽しみ」と「コンビニ」を入力した画面'],
    ['支出記録後のホーム画面', '支出すると残高が減り、紙幣・硬貨の表示も変化します', 'balance', 944, '残高9,500円の紙幣と硬貨、および支出履歴'],
    ['振り返り画面', '振り返りでは、支出のカテゴリーや満足度などから自分のお金の使い方を確認できます。一部の振り返りは翌日以降に回答できます', 'review', 991, '満足度の内訳とカテゴリー別の集計'],
  ];
  const dialog = document.getElementById('wallet-guide');
  const content = document.getElementById('guide-content');
  const title = document.getElementById('guide-step-title');
  const description = document.getElementById('guide-description');
  const image = document.getElementById('guide-image');
  const installStep = [
    'Visual Walletをアプリとして使おう',
    'ホーム画面に追加すると、毎回ブラウザを開かなくても、普通のアプリのように利用できます。',
  ];
  const notificationStep = [
    '翌日にお金の使い方を振り返ろう',
    '支出を記録した翌日に通知を受け取ることで、その買い物が自分にとって価値のあるものだったか振り返ることができます。',
  ];
  const extra = document.getElementById('guide-extra');
  const progress = document.getElementById('guide-progress');
  const skip = document.getElementById('guide-skip');
  const back = document.getElementById('guide-back');
  const next = document.getElementById('guide-next');
  let currentStep = 0;
  let steps = [];
  let opener;
  let touchStart;

  function showStep(index) {
    if (index < 0 || index >= steps.length) return;
    currentStep = index;
    const [heading, message, file, height, alt] = steps[index];
    title.textContent = heading;
    description.textContent = message;
    extra.replaceChildren();
    image.hidden = !file;
    if (file) {
      image.width = 540;
      image.height = height;
      image.alt = alt;
      image.src = './assets/guide/' + file + '.webp';
    } else if (steps[index] === installStep) {
      renderInstallInstructions(extra);
    } else {
      renderNotificationGuide(extra, () => dialog.close());
    }
    progress.textContent = (index + 1) + ' / ' + steps.length;
    progress.setAttribute('aria-label', steps.length + 'ページ中' + (index + 1) + 'ページ目');
    if (index === 0 && document.activeElement === back) next.focus();
    back.disabled = index === 0;
    next.textContent = index === steps.length - 1 ? 'はじめる' : '次へ';
    content.scrollTop = 0;
  }

  function openGuide(button, pwaOnly = false) {
    if (dialog.open) return;
    opener = button;
    steps = [
      ...(pwaOnly ? [] : originalSteps),
      ...(walletStandalone() ? [] : [installStep]),
      notificationStep,
    ];
    showStep(0);
    dialog.showModal();
    if (demoMode) return;
    try {
      if (!pwaOnly) localStorage.setItem(seenKey, '1');
      localStorage.setItem(pwaSeenKey, '1');
    } catch {
      // ストレージが使えない場合もガイドは操作できる。
    }
  }

  skip.addEventListener('click', () => dialog.close());
  back.addEventListener('click', () => showStep(currentStep - 1));
  next.addEventListener('click', () => {
    if (currentStep === steps.length - 1) dialog.close();
    else showStep(currentStep + 1);
  });

  dialog.addEventListener('close', () => {
    touchStart = undefined;
    (opener?.isConnected ? opener : document.querySelector('.guide-launch'))?.focus();
  });

  dialog.addEventListener('keydown', event => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    showStep(currentStep + (event.key === 'ArrowLeft' ? -1 : 1));
  });

  content.addEventListener('touchstart', event => {
    touchStart = event.touches.length === 1 ? event.touches[0] : undefined;
  }, { passive: true });

  content.addEventListener('touchend', event => {
    const start = touchStart;
    touchStart = undefined;
    if (!start || event.touches.length || event.changedTouches.length !== 1) return;
    const end = event.changedTouches[0];
    if (end.identifier !== start.identifier) return;
    const dx = end.clientX - start.clientX;
    const dy = end.clientY - start.clientY;
    if (Math.abs(dx) >= 48 && Math.abs(dx) > 1.5 * Math.abs(dy)) {
      showStep(currentStep + (dx < 0 ? 1 : -1));
    }
  }, { passive: true });

  content.addEventListener('touchcancel', () => {
    touchStart = undefined;
  });

  function addGuideButton() {
    const target = document.querySelector('#app .guide-settings') ||
      document.querySelector('#app .app-header, #app .setup-page .container, #app .corruption-card');
    if (!target || target.querySelector('.guide-launch')) return;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn btn--outline guide-launch';
    button.textContent = '使い方';
    button.setAttribute('aria-haspopup', 'dialog');
    button.addEventListener('click', () => openGuide(button));
    target.appendChild(button);
  }

  document.addEventListener('DOMContentLoaded', () => {
    const app = document.getElementById('app');
    addGuideButton();
    new MutationObserver(addGuideButton).observe(app, { childList: true });
    let firstVisit = false;
    let showPwa = false;
    try {
      firstVisit = ![seenKey, STORAGE_KEY, STORAGE_KEY_PREV, STORAGE_KEY_TMP]
        .some(key => localStorage.getItem(key) !== null);
      showPwa = !localStorage.getItem(pwaSeenKey);
    } catch {
      // 訪問を判定できない場合は「使い方」から開ける。
    }
    if (location.hash === reviewRoute) return;
    if (firstVisit) openGuide();
    else if (showPwa) openGuide(undefined, true);
  });
})();
