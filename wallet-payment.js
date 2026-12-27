'use strict';

// A simulation only. The ledger never reads this inventory or stores any frames.
function cashValue(cash) {
  return DENOMINATIONS.reduce((sum, d) => sum + d * (cash[d] || 0), 0);
}

// Every yen denomination divides the next larger one. A collection of smaller
// units worth at least d contains a subset worth d (group equal units upwards).
// So largest-first maximizes the subtotal under a cap, even with limited stock.
// For an achievable exact amount the same exchange minimizes the piece count.
function takeCash(stock, limit) {
  const selected = {};
  for (const d of DENOMINATIONS) {
    const count = Math.min(stock[d] || 0, Math.floor(limit / d));
    if (count) selected[d] = count;
    limit -= count * d;
  }
  return selected;
}

function planPayment(before, amount, stock = decomposeYen(before)) {
  if (!Number.isSafeInteger(before) || !Number.isSafeInteger(amount) || amount < 1 ||
      amount > before || cashValue(stock) !== before ||
      !DENOMINATIONS.every(d => Number.isSafeInteger(stock[d] ?? 0) && (stock[d] ?? 0) >= 0)) return null;
  const after = before - amount;
  // Maximizing the amount left behind minimizes overpayment. Choose the
  // fewest pieces for that tender amount separately (e.g. five 1s vs one 5).
  const tender = before - cashValue(takeCash(stock, after));
  const paid = takeCash(stock, tender);
  const change = decomposeYen(tender - amount);
  const result = {};
  for (const d of DENOMINATIONS) {
    const count = (stock[d] || 0) - (paid[d] || 0) + (change[d] || 0);
    if (count) result[d] = count;
  }
  if (cashValue(paid) - cashValue(change) !== amount || cashValue(result) !== after) return null;
  return { before, after, amount, stock, paid, change, result };
}

// Cache only the visual composition for the current period. A new period,
// edit, import or reload can always reconstruct the wallet from the real balance.
const visualCash = new WeakMap();

function walletStock(period, balance) {
  const cached = visualCash.get(period);
  if (cached && cashValue(cached) === balance) return cached;
  if (period) visualCash.delete(period);
  return decomposeYen(balance);
}

function preparePayment(period, before, amount, after) {
  const plan = planPayment(before, amount, walletStock(period, before));
  if (!plan || plan.after !== after) return null;
  visualCash.set(period, plan.result);
  return plan;
}

// Measure the old and new slots once, before first paint. Only tender leaves
// the old layer. Retained pieces in the new layer start at their old coordinates.
function paymentTracks(stage, plan, outgoing) {
  outgoing.className = 'cash-set wallet-overlay';
  // SVG patterns and masks use document-wide IDs even in separate SVGs.
  outgoing.innerHTML = cashLayerHtml(plan.stock).replaceAll('id="', 'id="old-').replaceAll('url(#', 'url(#old-');
  stage.append(outgoing);
  const final = stage.querySelector('.cash-set');
  const moved = [], paid = [], change = [], labels = [];
  const pieces = group => group ? [...group.querySelectorAll('.note-item, .coin-item')] : [];
  const track = (from, to) => {
    const a = from.getBoundingClientRect(), b = to.getBoundingClientRect();
    if (!b.width || !b.height) return;
    moved.push({ el: to, x: a.left - b.left, y: a.top - b.top, scale: a.width / b.width });
  };
  for (const d of DENOMINATIONS) {
    const selector = '[data-unit="' + d + '"]';
    const original = outgoing.querySelector(selector);
    const target = final.querySelector(selector);
    const old = pieces(original), next = pieces(target);
    const retained = (plan.stock[d] || 0) - (plan.paid[d] || 0);
    // Stacks are bounded. Even a 99 -> 98 change needs one visible outgoing note.
    const keep = Math.min(retained, Math.max(retained ? 1 : 0, old.length - (plan.paid[d] || 0)),
      next.length - (plan.change[d] ? 1 : 0));
    for (let i = 0; i < keep; i++) {
      old[i].style.visibility = 'hidden';
      track(old[i], next[i]);
    }
    if (plan.paid[d]) paid.push(...old.slice(keep).reverse());
    else old.slice(keep).forEach(el => el.style.visibility = 'hidden');
    if (plan.change[d]) change.push(...next.slice(keep));
    else if (next.length > keep) {
      // A previously hidden item comes into view at the back of a capped stack.
      for (const el of next.slice(keep)) track(old[0], el);
    }
    const a = original?.querySelector('.denom-label');
    const b = target?.querySelector('.denom-label');
    if (a && b && plan.stock[d] === plan.result[d]) {
      a.style.visibility = 'hidden';
      track(a, b);
    } else labels.push({ a, b });
  }
  return { moved, paid, change, labels };
}

const phase = (time, start, duration) => Math.min(1, Math.max(0, (time - start) / duration));
const easeOut = t => 1 - (1 - t) ** 3;
const stagger = (items, i, span) => i * Math.min(88, span / Math.max(1, items.length - 1));

function drawPayment(tracks, ms) {
  const { moved, paid, change, labels } = tracks;
  const shift = 1 - easeOut(phase(ms, 530, 650));
  for (const { el, x, y, scale } of moved) {
    el.style.transform = 'translate(' + x * shift + 'px,' + y * shift + 'px) scale(' + (1 + (scale - 1) * shift) + ')';
  }
  paid.forEach((el, i) => {
    const delay = stagger(paid, i, 95);
    const lift = easeOut(phase(ms, delay, 180));
    const flight = phase(ms, 190 + delay, 455 - delay);
    const direction = i % 2 ? 1 : -1;
    const note = el.classList.contains('note-item');
    const rise = flight ** 1.45;
    const y = -8 * lift - (note ? 47 : 131) * rise;
    // A bill tilts away as it clears the lip, keeping its face below the receipt.
    const scale = note ? 1 - .39 * flight : 1;
    const x = 'calc(' + (1 - scale) * 50 + '% + ' + direction * 14 * flight + 'px)';
    el.style.transform = 'translate(' + x + ',' + y + 'px) rotate(' + -direction * (lift + 6 * flight) + 'deg) scale(' + scale + ')';
    el.style.opacity = String(1 - phase(flight, .32, .68));
  });
  change.forEach((el, i) => {
    const t = phase(ms, 650 + stagger(change, i, 335), 455);
    const left = (1 - t) ** 2;
    const dx = i % 2 ? 15 : -15;
    const distance = el.classList.contains('note-item') ? 68 : 139;
    el.style.transform = 'translate(' + dx * left + 'px,' + -distance * left + 'px) rotate(' + dx * left / 2 + 'deg)';
    el.style.opacity = String(phase(t, 0, .35));
  });
  for (const { a, b } of labels) {
    if (a) a.style.opacity = String(1 - phase(ms, 260, 240));
    if (b) b.style.opacity = String(phase(ms, 890, 360));
  }
}

let activePayment = null;

function finishPayment() {
  activePayment?.finish();
}

function playPayment(plan, reduceMotion, onSettled) {
  finishPayment();
  const stage = document.querySelector('#wallet-anim-wrapper .wallet-visual');
  const amount = document.getElementById('balance-amount');
  const delta = document.getElementById('spend-tray-slot');
  if (!plan || !stage || !amount || !delta) { onSettled?.(); return; }
  const media = matchMedia('(prefers-reduced-motion: reduce)');
  const still = reduceMotion || media.matches;
  const outgoing = document.createElement('div');
  const yen = new Intl.NumberFormat('ja-JP');
  const controller = new AbortController();
  const options = { signal: controller.signal };
  let frame, timeout, settled = false;
  const payment = { finish };
  activePayment = payment;

  function settle() {
    if (settled) return;
    settled = true;
    outgoing.remove();
    stage.querySelectorAll('[style]').forEach(el => {
      el.style.removeProperty('transform');
      el.style.removeProperty('opacity');
    });
    amount.textContent = yen.format(plan.after) + ' 円';
    amount.removeAttribute('aria-label');
    stage.removeAttribute('data-paying');
    onSettled?.();
  }

  function finish() {
    if (activePayment !== payment) return;
    activePayment = null;
    controller.abort();
    cancelAnimationFrame(frame);
    clearTimeout(timeout);
    settle();
    delta.replaceChildren();
  }

  const receipt = document.createElement('span');
  receipt.textContent = (still ? yen.format(plan.before) + '円 ' : '') + '−' + yen.format(plan.amount) + '円';
  delta.replaceChildren(receipt);
  window.addEventListener('pagehide', finish, options);
  document.addEventListener('visibilitychange', () => { if (document.hidden) finish(); }, options);
  media.addEventListener('change', finish, options);
  if (document.hidden) { finish(); return; }
  if (still) {
    settle();
    timeout = setTimeout(finish, 2600);
    return;
  }

  try {
    const tracks = paymentTracks(stage, plan, outgoing);
    stage.dataset.paying = 'true';
    amount.setAttribute('aria-label', yen.format(plan.after) + '円');
    const started = performance.now();
    let last;
    function render(time) {
      if (!stage.isConnected) { finish(); return; }
      const ms = Math.max(0, time - started);
      if (ms >= 1500) settle();
      else {
        drawPayment(tracks, ms);
        const t = phase(ms, 200, 1200);
        const value = plan.before - Math.floor(plan.amount * t * (2 - t));
        if (value !== last) amount.textContent = yen.format(value) + ' 円';
        last = value;
      }
      receipt.style.opacity = String(phase(ms, 0, 130) * (1 - phase(ms, 2070, 330)));
      if (ms >= 2400) finish();
      else frame = requestAnimationFrame(render);
    }
    render(started);
    // No animation or delayed callback should leave an intermediate balance behind.
    timeout = setTimeout(finish, 2700);
    window.addEventListener('orientationchange', finish, options);
    const width = stage.clientWidth;
    window.addEventListener('resize', () => { if (stage.clientWidth !== width) finish(); }, options);
  } catch {
    finish();
  }
}
