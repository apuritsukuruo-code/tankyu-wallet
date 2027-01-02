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
    finishPayment();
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
    highlight(s, 1, button, '財布には今、1,000円入っています');
    s.page.classList.add('tour-look');
    const intro = setTimeout(() => {
      if (session !== s || s.step !== 1) return;
      s.page.classList.remove('tour-look');
      progress(2);
      s.tip.textContent = '350円の買い物をしてみましょう';
      layout(s);
    }, 1400);
    signal.addEventListener('abort', () => clearTimeout(intro), { once: true });
  }

  // Keep the progress bar outside the scrolling region, even with a keyboard.
  function frame(s) {
    const page = s.root.querySelector('.page');
    s.page = page;
    s.root.insertAdjacentHTML('afterbegin', `
      <div class="tour-header">
        <div class="tour-header-inner">
          <strong>体験モード</strong>
          <progress id="tour-progress" max="6" aria-label="体験の進み具合"></progress>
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

  function progress(number) {
    byId('tour-progress').value = number;
    byId('tour-counter').textContent = number + ' / 6';
  }

  // Amount, category and submission are three controls in one entry step.
  function updateStep(s, step) {
    s.step = step;
    s.root.dataset.step = step;
    progress(step === 1 ? 1 : step === 5 ? 4 : 3);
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
    const memo = byId('spend-memo-input');
    memo.value = '昼食のパン';
    const message = '昼食のパン代、350円を入力してみよう！';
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
      const tx = validateTransaction(amount.value, fun.dataset.cat, memo.value, 1000, s.data);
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
    const tx = s.data.transactions[0];
    const payment = preparePayment(s.period, s.period.opening, tx.amount, remaining);
    s.page.className = 'page tour-result tour-payment';
    s.page.innerHTML = `
      ${walletFaceHtml(remaining, walletStock(s.period, remaining), '体験用の残高')}
      <div class="tour-conclusion" hidden>
        <p>${formatCurrency(tx.amount)}円使って、残りは${formatCurrency(remaining)}円です。</p>
        <div class="welcome-actions">
          <button type="button" id="tour-review" class="btn btn--primary">3日後の振り返りを試す</button>
          <button type="button" id="tour-finish" class="tour-link">案内をスキップ</button>
        </div>
      </div>`;
    s.standalone = walletStandalone();
    s.page.classList.toggle('tour-still', s.data.settings.reduceMotion || matchMedia('(prefers-reduced-motion: reduce)').matches);
    const conclusion = s.page.querySelector('.tour-conclusion');
    byId('balance-amount').focus({ preventScroll: true });
    byId('tour-review').onclick = () => {
      if (!conclusion.hidden) review(s);
    };
    byId('tour-finish').onclick = () => {
      if (!conclusion.hidden) finish(s);
    };
    playPayment(payment, s.data.settings.reduceMotion, () => {
      if (session !== s || s.step !== 5) return;
      progress(5);
      conclusion.hidden = false;
    });
  }

  // A practice response is UI-only, even when continuing in the demo.
  function review(s) {
    progress(6);
    const tx = s.data.transactions[0];
    infoPage(s, 'review', `
      <section class="tour-info-card">
        <h1 tabindex="-1">3日後、もう一度考える</h1>
        <p class="tour-purchase">${escapeWalletHtml(tx.memo)}　${formatCurrency(tx.amount)}円</p>
        <p>${decisionQuestion}</p>
        <div class="tour-ratings" role="group" aria-label="購入判断を選ぶ練習">
          ${decisionChoices.map(([, label]) =>
            `<button type="button" class="cat-btn" aria-pressed="false">${label}</button>`).join('')}
        </div>
        <details class="practice-extra" hidden><summary>満足度も選ぶ（任意）</summary>
          ${reviewChoices.slice(0,3).map(([,label])=>`<button class="cat-btn" type="button" aria-pressed="false">${label}</button>`).join('')}
        </details>
        <p role="status" id="tour-response">数日後に、自分の選択を振り返れます。</p>
      </section>
      <div class="welcome-actions">
        <button type="button" id="tour-more" class="btn btn--primary">次へ</button>
        <button type="button" id="tour-finish" class="tour-link">追加案内をスキップ</button>
      </div>`);
    const buttons = s.page.querySelectorAll('.tour-ratings button');
    for (const button of buttons) button.onclick = () => {
      for (const item of buttons) item.setAttribute('aria-pressed', String(item === button));
      s.page.querySelector('.practice-extra').hidden = button === buttons[4];
      byId('tour-response').textContent = '満足していても、次の選択は自由です。体験中の回答は保存されません。';
    };
    const scores = s.page.querySelectorAll('.practice-extra button');
    for (const b of scores) b.onclick=()=>scores.forEach(item=>item.setAttribute('aria-pressed',String(item===b)));
    byId('tour-more').onclick = () => advice(s, s.standalone ? 7 : 6);
    byId('tour-finish').onclick = () => finish(s);
  }

  function infoPage(s, step, content) {
    finishPayment();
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
          ? 'すぐに開けて、振り返り通知も設定できます。'
          : '使いにくいところや、ほしい機能を教えてください。'}</p>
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
        <p>自分の財布を使うか、デモで続きを試せます。</p>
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
    finishPayment();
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
