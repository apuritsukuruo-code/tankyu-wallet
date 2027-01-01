const walletGuide = (() => {
  'use strict';

  const seenKey = 'visualWallet.guide.seen';
  const legacyPwaKey = 'visualWallet.guide.pwa.v1';
  const feedbackSeenKey = 'visualWallet.guide.feedback.v1';
  const installSeenKey = 'visualWallet.guide.install.v1';
  const notificationSeenKey = 'visualWallet.guide.standaloneNotifications.v1';
  const originalSteps = [
    ['ホームから始めよう', '最初の残高は0円です。ホームで「財布にお金を入れる」を押します。', 'empty.png', 844, '残高0円と財布にお金を入れるボタン', 390],
    ['財布にお金を入れる', '貯金したい分を引いて、今月使える金額を入力します。「財布に追加する」で確定します。', 'funds.png', 362, '今月入れる金額の入力欄と確定ボタン', 352],
    ['ホーム画面', '今使える金額が紙幣と硬貨で表示されます。よく使う支出は、候補を選び「記録する」で登録できます。', 'home.webp', 800, '残高1,000円と千円札が表示されたホーム画面'],
    ['支出記録画面', '金額とカテゴリーを選びます。過去の支出は日付を選ぶと、その場で振り返れます。同じ日の支出には「記録して続ける」が便利です。', 'expense.webp', 800, '350円の支出に「楽しみ」と「おやつ」を入力した画面'],
    ['支出記録後のホーム画面', '350円使うと、千円札が出て650円のお釣りが戻ります。金種はイメージで、実際の支払い方法は記録しません。', 'balance.webp', 800, '残高650円の硬貨、および支出履歴'],
    ['振り返り画面', '支出の翌日0時から振り返れます。思い出せない支出は「覚えていない」を選べます。回答は内訳の一覧から変更できます。', 'review.webp', 800, '満足度の内訳とカテゴリー別の集計'],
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
    'iPhone・iPadではホーム画面に追加したアプリを開きます。「設定」の「振り返り通知」で通知を有効にし、時刻を選べます。',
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
    const [heading, message, visual, height, alt, width = 540] = step;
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
      image.width = width;
      image.height = height;
      image.alt = alt;
      image.src = './assets/guide/' + visual;
    } else if (step === feedbackStep) {
      markGuide(feedbackSeenKey);
      renderFeedbackGuide(extra);
    } else if (step === installStep) {
      markGuide(installSeenKey);
      extra.innerHTML = `
        <p>ホーム画面から開くことで、翌日の振り返り通知も利用できるようになります。</p>
        ${walletAppleMobile() ? '<p class="wallet-pwa-note">iPhone・iPadでは、Safariの共有メニューからご自身で追加します。</p>' : ''}
        <button class="btn btn--primary" type="button" id="guide-show-install">ホーム画面に追加</button>
        <button class="btn btn--outline" type="button" id="guide-later-install">閉じる</button>`;
      extra.querySelector('#guide-show-install').addEventListener('click', () => openInstallGuide(opener));
      extra.querySelector('#guide-later-install').addEventListener('click', () => dialog.close());
    }
    const label = installing ? 'ステップ' : 'ページ';
    progress.textContent = (installing ? 'ステップ ' : '') + (index + 1) + ' / ' + steps.length;
    progress.setAttribute('aria-label', steps.length + label + '中' + (index + 1) + label + '目');
    back.disabled = index === 0;
    next.hidden = step === installStep;
    next.textContent = index === steps.length - 1 ? '閉じる' : '次へ';
    if (dialog.open && (hadExtraFocus || (focused === back && back.disabled) || (focused === next && next.hidden))) {
      (next.hidden ? extra.querySelector('button') : next)?.focus();
    }
    content.scrollTop = 0;
  }

  function openGuide(button) {
    if (document.querySelector('dialog[open]')) return;
    opener = button;
    installing = false;
    skip.textContent = '閉じる';
    steps = [...originalSteps,
      ['カテゴリーを自分好みに', '「設定」のカテゴリー管理で、項目を追加したり、名前や順番を変えたりできます。使わない項目は非表示にできます。'],
      ['予算と自由費', 'おこづかいが増えたら、ホームの「＋ 自由費を追加」で今月使える金額を増やせます。月が替わったら「＋ 財布にお金を入れる」から今月分を入力し、前回の残高を「全額繰り越す」「一部を繰り越す」「繰り越さない」から選んで確定します。'],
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
      document.querySelector('#app .app-header, #app .corruption-card');
    if (!target || target.querySelector('.guide-launch')) return;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn btn--outline guide-launch';
    if (target.classList.contains('guide-settings')) {
      button.className = 'setting-row guide-launch';
      button.innerHTML = walletIcon('book') + '使い方を見る';
    } else {
      button.setAttribute('aria-label', '使い方');
      button.title = '使い方';
      button.innerHTML = walletIcon('help');
    }
    button.setAttribute('aria-haspopup', 'dialog');
    button.addEventListener('click', () => {
      if (target.closest('.home-page')) openHelp(button);
      else openGuide(button);
    });
    target.appendChild(button);
  }

  document.addEventListener('DOMContentLoaded', () => {
    const app = document.getElementById('app');
    addGuideButton();
    new MutationObserver(addGuideButton).observe(app, { childList: true });
    if (location.hash === reviewRoute) return;
    if (walletStandalone()) openStandaloneNotification();
    const question = document.querySelector('#wallet-notification-guide[open]');
    if (question) question.addEventListener('close', walletTour.offer, { once: true });
    else walletTour.offer();
  });

  function openHelp(button) {
    if (document.querySelector('dialog[open]')) return;
    const menu = document.createElement('dialog');
    menu.id = 'wallet-help';
    menu.className = 'guide-dialog';
    menu.setAttribute('aria-labelledby', 'wallet-help-title');
    menu.innerHTML = `
      <h2 id="wallet-help-title">Visual Walletの使い方</h2>
      <button type="button" id="help-tour" class="btn btn--primary" aria-describedby="help-tour-hint">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9a5 5 0 1 1 9-3M9 14V7a1.6 1.6 0 0 1 3.2 0v4l6 1.5c1.5.4 2 1.5 1.8 3L19 21H9L4 14a1.6 1.6 0 0 1 2.5-2z"/></svg>
        操作しながら覚える
      </button>
      <p id="help-tour-hint">約30秒で支出の記録を体験できます。</p>
      <button type="button" id="help-guide" class="btn btn--outline" aria-describedby="help-guide-hint">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 6Q8 3 2 5v14q6-2 10 1 4-3 10-1V5q-6-2-10 1v14"/></svg>
        使い方を詳しく見る
      </button>
      <p id="help-guide-hint">各機能の説明を画像付きで確認できます。</p>
      <button type="button" id="help-close" class="tour-link">閉じる</button>`;
    document.body.append(menu);
    menu.onclose = () => menu.remove();
    menu.querySelector('#help-close').onclick = () => menu.close();
    menu.querySelector('#help-tour').onclick = () => { menu.close(); walletTour.start(); };
    menu.querySelector('#help-guide').onclick = () => { menu.close(); openGuide(button); };
    menu.showModal();
  }

  return { openGuide, openInstallGuide };
})();

function openWalletInstallGuide(button) {
  walletGuide.openInstallGuide(button);
}
