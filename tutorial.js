'use strict';

// The exercise owns its data. Only the explicit "continue demo" action hands it
// to the rest of the app. It never calls saveData or dispatches a save event.
const walletTour = (() => {
  let session;
  const byId = id => document.getElementById(id);
  const firstVisit = () => {
    try {
      return location.hash !== reviewRoute && ![
        STORAGE_KEY, STORAGE_KEY_PREV, STORAGE_KEY_TMP, walletPushKey,
        'visualWallet.guide.seen', 'visualWallet.guide.pwa.v1',
      ].some(key => localStorage.getItem(key) !== null);
    } catch { return false; }
  };

  function offer() {
    if (!firstVisit() || !document.querySelector('.home-page') || document.querySelector('dialog[open]')) return;
    const welcome = document.createElement('dialog');
    welcome.id = 'wallet-welcome';
    welcome.className = 'guide-dialog';
    welcome.setAttribute('aria-label', 'Visual Walletの初回案内');
    welcome.innerHTML = `
        <div class="welcome-inner">
          <div class="welcome-brand">
            <svg aria-hidden="true" viewBox="0 0 36 36" fill="none">
              <rect width="36" height="36" rx="10" fill="#2563eb"/>
              <path d="M8 14v-2a2 2 0 0 1 2-2l13-3v6" stroke="white" stroke-width="2"/>
              <rect x="7" y="12" width="22" height="16" rx="3" fill="white"/>
              <path d="M29 17h-6a3 3 0 0 0 0 6h6" fill="#2563eb"/>
              <circle cx="23" cy="20" r="1" fill="white"/>
            </svg>
            Visual Wallet
          </div>
          <div class="welcome-art" aria-hidden="true">
            <div class="welcome-wallet">
              <div class="welcome-card"></div>
              <div class="welcome-note">${banknoteSVG(1000, 0)}</div>
              <div class="welcome-pocket"><span></span></div>
            </div>
            <div class="welcome-coin large">${coinSVG(500, 0)}</div>
            <div class="welcome-coin small">${coinSVG(100, 0)}</div>
            <i></i><i></i>
          </div>
          <h1>お金が減る感覚を、<br><span>目で体験しよう。</span></h1>
          <div class="welcome-actions">
            <button type="button" id="welcome-try" class="btn btn--primary">まずは体験する<span>（約30秒）</span></button>
            <button type="button" id="welcome-own" class="btn btn--outline">自分の財布を使う</button>
            <button type="button" id="welcome-guide" class="tour-link" aria-haspopup="dialog">使い方を見る</button>
          </div>
        </div>
    `;
    document.body.append(welcome);
    function dismiss() {
      welcome.close();
      welcome.remove();
      try { localStorage.setItem('visualWallet.guide.seen', '1'); } catch { /* Storage may be unavailable. */ }
    }
    welcome.oncancel = dismiss;
    welcome.onclose = () => welcome.remove();
    byId('welcome-try').onclick = () => { dismiss(); start(); };
    byId('welcome-own').onclick = dismiss;
    byId('welcome-guide').onclick = () => {
      dismiss();
      walletGuide.openGuide(document.querySelector('.guide-launch'));
    };
    welcome.showModal();
  }

  function start() {
    if (session || document.querySelector('dialog[open]')) return;
    const data = createDefaultData();
    data.settings.monthlyBudget = 1000;
    data.settings.reduceMotion = !!appData?.settings.reduceMotion;
    const period = ensurePeriod(data, new Date(), 1000);
    const controller = new AbortController();
    const { signal } = controller;
    const root = getAppRoot();
    // Retain the originating screen (including its event handlers and drafts).
    const s = session = {
      root, data, period, controller, step: 0,
      origin: [...root.childNodes], scrollY: window.scrollY, focus: document.activeElement,
    };
    document.body.classList.add('tour-active');
    root.classList.add('tour');
    const viewport = window.visualViewport;
    const resize = () => {
      if (s !== session) return;
      root.style.top = (viewport?.offsetTop || 0) + 'px';
      root.style.height = (viewport?.height || window.innerHeight) + 'px';
      layout(s);
    };
    window.addEventListener('resize', resize, { signal });
    viewport?.addEventListener('resize', resize, { signal });
    viewport?.addEventListener('scroll', resize, { signal });
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && !document.querySelector('dialog[open]')) skip();
    }, { signal });
    s.observer = new ResizeObserver(() => layout(s));
    resize();
    renderHomeScreen(data, null);
    frame(s);
    const button = byId('spend-btn');
    button.addEventListener('click', () => spend(s), { once: true });
    highlight(s, 1, button, 'ここをタップして、\n支出を記録してみよう！');
  }

  // Keep the progress bar outside the scrolling region, even with a keyboard.
  function frame(s) {
    const page = s.root.querySelector('.page');
    s.page = page;
    s.root.insertAdjacentHTML('afterbegin', `
      <div class="tour-header">
        <div class="tour-header-inner">
          <strong>体験モード</strong>
          <progress id="tour-progress" max="5" aria-label="体験の進み具合"></progress>
          <span id="tour-counter"></span>
          <button type="button" id="tour-skip">スキップ</button>
        </div>
      </div>
      <div class="tour-stage"></div>`);
    byId('tour-skip').onclick = skip;
    s.stage = s.root.querySelector('.tour-stage');
    s.stage.append(page);
    s.tip = document.createElement('aside');
    s.tip.id = 'tour-tip';
    s.tip.setAttribute('role', 'status');
    page.append(s.tip);
    s.observer.disconnect();
    s.observer.observe(s.stage);
    s.observer.observe(s.tip);
  }

  function updateStep(s, step) {
    s.step = step;
    s.root.dataset.step = step;
    byId('tour-progress').value = step;
    byId('tour-counter').textContent = step + ' / 5';
  }

  function highlight(s, step, target, text) {
    updateStep(s, step);
    if (s.target) {
      s.observer.unobserve(s.target);
      s.target.classList.remove('tour-target');
    }
    s.target = target;
    s.observer.observe(target);
    s.page.querySelectorAll('button, input').forEach(control => {
      control.disabled = control !== target;
    });
    target.classList.add('tour-target');
    target.setAttribute('aria-describedby', 'tour-tip');
    s.tip.textContent = text;
    if (step === 2) {
      const fill = document.createElement('button');
      fill.type = 'button';
      fill.id = 'tour-fill';
      fill.textContent = '350円を入力';
      fill.onclick = () => {
        target.value = '350';
        target.dispatchEvent(new Event('input', { bubbles: true }));
      };
      s.tip.append(fill);
    }
    layout(s);
    if (step !== 2) target.focus({ preventScroll: true });
  }

  // Position against the actual control, not a particular phone's coordinates.
  // The tip scrolls with the page. Its arrow always points at the control.
  function layout(s) {
    if (session !== s || !s.target?.isConnected || s.step >= 5) return;
    const { stage, page, target, tip } = s;
    s.root.classList.toggle('tour-compact', stage.clientHeight < 300);
    const rect = target.getBoundingClientRect();
    const area = page.getBoundingClientRect();
    const center = rect.left - area.left + rect.width / 2;
    const left = Math.max(12, Math.min(center - tip.offsetWidth / 2, area.width - tip.offsetWidth - 12));
    const above = s.step === 4;
    const gap = s.root.classList.contains('tour-compact') ? 18 : 30;
    const y = rect.top - area.top;
    const top = above ? y - tip.offsetHeight - gap : y + rect.height + gap;
    tip.classList.toggle('tour-tip-above', above);
    tip.style.left = left + 'px';
    tip.style.top = top + 'px';
    tip.style.setProperty('--arrow', (center - left) + 'px');
    const start = Math.min(y, top);
    const end = Math.max(y + rect.height, top + tip.offsetHeight);
    page.style.paddingBottom = (tip.offsetHeight + 48) + 'px';
    const height = stage.clientHeight;
    if (start < stage.scrollTop + 12 || end > stage.scrollTop + height - 12) {
      stage.scrollTop = start - Math.max(12, (height - (end - start)) / 2);
    }
  }

  function spend(s) {
    if (session !== s || s.step !== 1) return;
    renderSpendScreen(calcBalance(s.data, s.period.id), s.data);
    frame(s);
    const amount = byId('spend-amount-input');
    const fun = s.page.querySelector('[data-cat="fun"]');
    const submit = byId('spend-submit-btn');
    const message = 'コンビニで350円のおやつを買ったとします。350円と入力してみよう！';
    amount.placeholder = '350';
    highlight(s, 2, amount, message);
    function checkAmount(event) {
      if (s !== session || s.step !== 2 || event.isComposing) return;
      if (normalizeInput(amount.value) !== '350') return;
      amount.value = '350';
      amount.blur();
      highlight(s, 3, fun, '今回は「楽しみ」を選んでみよう！');
    }
    amount.addEventListener('input', checkAmount);
    amount.addEventListener('compositionend', checkAmount);
    fun.onclick = () => {
      if (session !== s || s.step !== 3) return;
      fun.classList.add('cat-btn--selected');
      fun.setAttribute('aria-pressed', 'true');
      highlight(s, 4, submit, '最後にここをタップ！');
    };
    byId('spend-form').onsubmit = event => {
      event.preventDefault();
      if (s !== session || s.step !== 4 || s.data.transactions.length) return;
      const tx = validateTransaction(amount.value, fun.dataset.cat, 'コンビニのおやつ', 1000, s.data);
      if (!tx.ok || tx.amount !== 350 || tx.categoryId !== 'fun') {
        highlight(s, 2, amount, message);
        return;
      }
      submit.disabled = true;
      const now = new Date();
      // A month boundary during the exercise only affects this temporary period.
      s.period.yearMonth = getLocalYearMonth(now);
      s.data.transactions.push(createTransaction(s.period.id, tx.amount, tx.categoryId, tx.memo, now));
      result(s);
    };
  }

  function result(s) {
    updateStep(s, 5);
    s.observer.disconnect();
    s.stage.scrollTop = 0;
    const remaining = calcBalance(s.data, s.period.id);
    s.page.style.removeProperty('padding-bottom');
    s.page.className = 'page tour-result';
    s.page.innerHTML = `
      <section class="tour-receipt">
        <p class="tour-equation">1,000円 <span>−350円</span></p>
        <h1 tabindex="-1" id="balance-amount"><span class="tour-before" aria-hidden="true">1,000<small> 円</small></span><span class="tour-after">${formatCurrency(remaining)}<small> 円</small></span></h1>
        <div id="wallet-anim-wrapper" class="wallet-anim-wrapper">${buildWalletHtml(remaining)}</div>
        <p>残りは650円。<br>使った分だけ、財布の中身が変わります。</p>
      </section>
      <div class="welcome-actions">
        <button type="button" id="tour-more" class="btn btn--primary">次へ</button>
        <button type="button" id="tour-finish" class="tour-link">追加案内をスキップ</button>
      </div>`;
    const reduced = s.data.settings.reduceMotion || matchMedia('(prefers-reduced-motion: reduce)').matches;
    s.page.classList.toggle('tour-still', reduced);
    if (!reduced) animateWalletChange(byId('wallet-anim-wrapper'), 1000);
    byId('balance-amount').focus({ preventScroll: true });
    s.standalone = walletStandalone();
    byId('tour-more').onclick = () => advice(s, s.standalone ? 7 : 6);
    byId('tour-finish').onclick = () => finish(s);
  }

  function infoPage(s, step, content) {
    s.step = step;
    s.root.dataset.step = step;
    s.page.className = 'page tour-result tour-info';
    s.page.innerHTML = content;
    s.stage.scrollTop = 0;
    s.page.querySelector('h1').focus({ preventScroll: true });
  }

  function advice(s, step) {
    const install = step === 6;
    const count = s.standalone ? 1 : 2;
    const current = count - (install ? 1 : 0);
    const progress = byId('tour-progress');
    progress.max = count;
    progress.value = current;
    progress.setAttribute('aria-label', '追加案内の進み具合');
    byId('tour-counter').textContent = current + ' / ' + count;
    s.root.querySelector('.tour-header strong').textContent = '追加案内';
    const form = getFeedbackUrl();
    infoPage(s, step, `
      <section class="tour-info-card">
        <h1 tabindex="-1">${install ? 'ホーム画面に追加しよう' : 'あなたの意見を聞かせてください'}</h1>
        <p>${install
          ? 'ホーム画面に追加すると、アプリのようにすぐに開けて、翌日の振り返り通知も受け取れるようになります。'
          : 'Visual Walletは、皆さんの意見を参考に改善しています。使いにくいところや、追加してほしい機能などがあれば、いつでも教えてください。'}</p>
        ${install ? installSummary() : feedbackSummary()}
      </section>
      <div class="welcome-actions">
        ${install ? '<button type="button" id="tour-install" class="btn btn--outline" aria-haspopup="dialog">追加方法を見る</button>'
          : form ? '<a href="' + escapeWalletHtml(form) + '" target="_blank" rel="noopener noreferrer" id="tour-feedback" class="btn btn--outline">意見・要望を送る ↗</a>' : '<p>ご意見フォームは準備中です。</p>'}
        <button type="button" class="btn btn--primary" id="tour-next">次へ</button>
      </div>`);
    if (install) byId('tour-install').onclick = event => walletGuide.openInstallGuide(event.currentTarget);
    byId('tour-next').onclick = () => install ? advice(s, 7) : finish(s);
  }

  function finish(s) {
    s.root.querySelector('.tour-header').remove();
    infoPage(s, 8, `
      <section class="tour-info-card">
        <div class="tour-done" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M5 12l5 5L20 7" stroke-linecap="round" stroke-linejoin="round"/></svg></div>
        <h1 tabindex="-1">準備完了！</h1>
        <p>これでVisual Walletの基本的な使い方は完了です。実際に自分のお金を管理してみましょう。</p>
      </section>
      <div class="welcome-actions">
        <button type="button" id="tour-own" class="btn btn--primary">自分の財布を使う</button>
        <button type="button" id="tour-demo" class="btn btn--outline">デモモードを続ける</button>
        <button type="button" id="tour-guide" class="tour-link" aria-haspopup="dialog">その他の使い方を見る</button>
      </div>`);
    byId('tour-guide').onclick = event => walletGuide.openGuide(event.currentTarget);
    byId('tour-own').onclick = () => {
      if (!demoMode) return returnToWallet();
      stop();
      resetWalletSession();
      demoMode = false;
      init();
    };
    byId('tour-demo').onclick = () => {
      if (s !== session) return;
      stop();
      enterWalletDemo(s.data);
    };
  }

  function stop() {
    if (!session) return;
    const { controller, observer, root } = session;
    session = null;
    controller.abort();
    observer.disconnect();
    root.classList.remove('tour', 'tour-compact');
    root.style.removeProperty('top');
    root.style.removeProperty('height');
    delete root.dataset.step;
    document.body.classList.remove('tour-active');
    root.replaceChildren();
  }

  function returnToWallet() {
    const s = session;
    if (!s) return;
    stop();
    if (!demoMode) {
      try {
        if (localStorage.getItem(STORAGE_KEY) !== loadedPrimary) return init();
      } catch { /* Keep the original screen if storage becomes unavailable. */ }
    }
    if (refreshWalletMonth()) return;
    s.root.replaceChildren(...s.origin);
    s.focus?.focus({ preventScroll: true });
    window.scrollTo(0, s.scrollY);
  }

  function skip() {
    if (session?.step === 6) advice(session, 7);
    else if (session?.step === 7) finish(session);
    else returnToWallet();
  }

  return { offer, start, stop, get active() { return !!session; } };
})();
