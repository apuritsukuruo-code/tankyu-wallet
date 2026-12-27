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
