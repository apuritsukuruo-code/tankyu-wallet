const walletGuide = (() => {
  'use strict';

  const seenKey = 'visualWallet.guide.seen';
  const legacyPwaKey = 'visualWallet.guide.pwa.v1';
  const feedbackSeenKey = 'visualWallet.guide.feedback.v1';
  const installSeenKey = 'visualWallet.guide.install.v1';
  const notificationSeenKey = 'visualWallet.guide.standaloneNotifications.v1';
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
  const feedbackStep = [
    'あなたの意見を聞かせてください',
    'Visual Walletは、皆さんの意見を参考に、より使いやすいアプリへと改善していきます。',
  ];
  const installStep = [
    'ホーム画面に追加しよう',
    'Visual Walletをホーム画面に追加すると、通常のアプリのようにいつでも簡単に開くことができます。',
  ];
  const notificationHelp = [
    '翌日の振り返り通知',
    '「設定 → 振り返り通知」から通知をオンにできます。通知を受け取る時刻やオン・オフはいつでも変更できます。',
  ];
  const extra = document.getElementById('guide-extra');
  const progress = document.getElementById('guide-progress');
  const skip = document.getElementById('guide-skip');
  const back = document.getElementById('guide-back');
  const next = document.getElementById('guide-next');
  let currentStep = 0;
  let steps = [];
  let opener;
  let installing = false;
  let touchStart;

  function markGuide(key) {
    if (demoMode || walletTour.active || (key !== notificationSeenKey && document.getElementById('wallet-welcome'))) return;
    try { localStorage.setItem(key, '1'); } catch { /* 案内は引き続き使える */ }
  }

  function showStep(index) {
    if (index < 0 || index >= steps.length) return;
    currentStep = index;
    const focused = document.activeElement;
    const hadExtraFocus = extra.contains(focused);
    const step = steps[index];
    const [heading, message, visual, height, alt] = step;
    title.textContent = heading;
    description.textContent = message;
    extra.replaceChildren();
    image.hidden = installing || !visual;
    if (installing) {
      extra.innerHTML = visual;
      if (height) {
        const native = document.createElement('button');
        native.className = 'btn btn--primary';
        native.type = 'button';
        native.dataset.walletInstall = '';
        native.textContent = 'インストール画面を開く';
        native.addEventListener('click', promptWalletInstall);
        extra.appendChild(native);
        updateInstallButtons();
      }
      const note = document.createElement('p');
      note.className = 'wallet-pwa-note';
      note.textContent = index === steps.length - 1
        ? guideDataTransfer : '画面は操作例です。OSやブラウザによって表示が変わります。';
      extra.appendChild(note);
    } else if (visual) {
      image.width = 540;
      image.height = height;
      image.alt = alt;
      image.src = './assets/guide/' + visual + '.webp';
    } else if (step === feedbackStep) {
      markGuide(feedbackSeenKey);
      renderFeedbackGuide(extra);
    } else if (step === installStep) {
      markGuide(installSeenKey);
      extra.innerHTML = `
        <p>ホーム画面から開くことで、翌日の振り返り通知も利用できるようになります。</p>
        ${walletAppleMobile() ? '<p class="wallet-pwa-note">iPhone・iPadでは、Safariの共有メニューからご自身で追加します。</p>' : ''}
        <button class="btn btn--primary" type="button" id="guide-show-install">ホーム画面に追加</button>
        <button class="btn btn--outline" type="button" id="guide-later-install">あとで追加する</button>`;
      extra.querySelector('#guide-show-install').addEventListener('click', () => openInstallGuide(opener));
      extra.querySelector('#guide-later-install').addEventListener('click', () => dialog.close());
    }
    const label = installing ? 'ステップ' : 'ページ';
    progress.textContent = (installing ? 'ステップ ' : '') + (index + 1) + ' / ' + steps.length;
    progress.setAttribute('aria-label', steps.length + label + '中' + (index + 1) + label + '目');
    back.disabled = index === 0;
    next.hidden = step === installStep;
    next.textContent = index === steps.length - 1 ? (installing ? '閉じる' : 'はじめる') : '次へ';
    if (dialog.open && (hadExtraFocus || (focused === back && back.disabled) || (focused === next && next.hidden))) {
      (next.hidden ? extra.querySelector('button') : next)?.focus();
    }
    content.scrollTop = 0;
  }

  function openGuide(button) {
    if (document.querySelector('dialog[open]')) return;
    opener = button;
    installing = false;
    skip.textContent = 'スキップ';
    steps = [...originalSteps,
      ['カテゴリーを自分好みに', '「設定」のカテゴリー管理で、項目を追加したり、名前や順番を変えたりできます。使わない項目は非表示にできます。'],
      ['予算と自由費', 'おこづかいが増えたら、ホームの「＋ 自由費を追加」で今月使える金額を増やせます。翌月は前の月の残高を繰り越せます。'],
      notificationHelp, feedbackStep];
    if (!walletStandalone()) steps.push(installStep);
    markGuide(seenKey);
    showStep(0);
    dialog.showModal();
  }

  function openInstallGuide(button) {
    if (walletStandalone() || document.querySelector('dialog[open]:not(#wallet-guide)')) return;
    opener = button;
    installing = true;
    skip.textContent = '閉じる';
    steps = walletInstallSteps();
    markGuide(installSeenKey);
    showStep(0);
    if (!dialog.open) dialog.showModal();
    else skip.focus();
  }

  function openStandaloneNotification() {
    if (document.querySelector('dialog[open]') || !shouldOfferStandaloneNotification()) return;
    const notification = document.getElementById('wallet-notification-guide');
    const panel = notification.querySelector('.guide-notification-body');
    const enable = panel.querySelector('#guide-enable-push');
    const later = panel.querySelector('#guide-later-push');
    const status = panel.querySelector('[role="status"]');
    panel.querySelector('.guide-notification-icon').innerHTML = guideBellIcon;
    panel.querySelector('.guide-notification-transfer').textContent = guideDataTransfer;
    markGuide(notificationSeenKey);
    enable.addEventListener('click', async () => {
      enable.disabled = true;
      try {
        await enableWalletPush();
        notification.close();
      } catch {
        status.textContent = walletPushBlock() || '通知を有効にできませんでした。あとから設定画面で変更できます。';
        enable.disabled = Boolean(walletPushBlock());
      }
    });
    later.addEventListener('click', () => notification.close());
    notification.showModal();
  }

  function shouldOfferStandaloneNotification() {
    if (!walletStandalone() || walletPushBlock() || readPushPreferences().enabled) return false;
    try {
      if (localStorage.getItem(notificationSeenKey)) return false;
      // 以前のホーム画面版と同じ履歴を持つ利用者には、案内を繰り返さない。
      const legacy = localStorage.getItem(legacyPwaKey) && localStorage.getItem(STORAGE_KEY);
      return !legacy || Boolean(localStorage.getItem(installSeenKey));
    } catch {
      return false;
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
    if (walletTour.active) return;
    const target = document.querySelector('#app .guide-settings') ||
      document.querySelector('#app .app-header, #app .setup-page .container, #app .corruption-card');
    if (!target || target.querySelector('.guide-launch')) return;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn btn--outline guide-launch';
    button.textContent = target.classList.contains('guide-settings') ? '使い方を見る' : '使い方';
    button.setAttribute('aria-haspopup', 'dialog');
    button.addEventListener('click', () => openGuide(button));
    target.appendChild(button);
  }

  document.addEventListener('DOMContentLoaded', () => {
    const app = document.getElementById('app');
    addGuideButton();
    new MutationObserver(addGuideButton).observe(app, { childList: true });
    if (location.hash === reviewRoute) return;
    if (walletStandalone()) openStandaloneNotification();
  });

  function offerInstall() {
    if (walletStandalone()) return;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn btn--outline';
    button.textContent = 'ホーム画面に追加する方法';
    button.addEventListener('click', () => openInstallGuide(button));
    document.getElementById('wallet-anim-wrapper')?.after(button);
  }

  return { openGuide, openInstallGuide, offerInstall };
})();

function openWalletInstallGuide(button) {
  walletGuide.openInstallGuide(button);
}
