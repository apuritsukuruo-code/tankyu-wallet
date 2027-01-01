'use strict';

// Calendar dates are civil dates, never instants parsed from YYYY-MM-DD.
function expenseDay(date = new Date()) {
  return getLocalYearMonth(date) + '-' + String(date.getDate()).padStart(2, '0');
}

function dayBefore(date) {
  return expenseDay(new Date(date.getFullYear(), date.getMonth(), date.getDate() - 1, 12));
}

function validExpenseDay(day) {
  if (typeof day !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(day)) return false;
  const [y, m, d] = day.split('-').map(Number);
  return y >= 100 && expenseDay(new Date(y, m - 1, d, 12)) === day;
}

function validExpenseTime(value) {
  return typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
}

function validateExpenseWhen({ day, time, openedOn }, now) {
  const today = expenseDay(now);
  if (openedOn && openedOn !== today) {
    return { ok: false, error: openedOn.slice(0,7) !== today.slice(0,7) ?
      '月が替わりました。支出日を選び直してください。' : '日付が変わりました。支出日を選び直してください。' };
  }
  if (!validExpenseDay(day) || day > today) return { ok: false, error: '今日までの正しい支出日を選んでください。' };
  if (time != null && time !== '') {
    if (!validExpenseTime(time)) return { ok: false, error: '支出時刻を確認してください。' };
    const [hour, minute] = time.split(':').map(Number);
    if (day === today && hour * 60 + minute > now.getHours() * 60 + now.getMinutes()) {
      return { ok: false, error: '未来の支出時刻は指定できません。' };
    }
  }
  return { ok: true };
}

function expenseTime(tx) {
  if ('spentTime' in tx) return tx.spentTime || null;
  const legacy = reviewTime(tx);
  return legacy?.label === '支出時刻' ? legacy.time.slice(0, 5) : null;
}

function expenseReady(tx, now) {
  // The demo may intentionally unlock practice examples on the first of a month.
  return tx.localDate < expenseDay(now) || (demoMode && Date.parse(tx.eligibleAt) <= +now);
}

function expensePeriod(data, day) {
  return data.periods.find(p => p.yearMonth === day.slice(0, 7));
}

function dateTransaction(data, tx, when, now) {
  let period = expensePeriod(data, when.day);
  if (!period) {
    if (when.day.slice(0,7) === getLocalYearMonth(now)) {
      return { ok: false, error: '今月の支出を記録するには、ホームで財布にお金を入れてください。' };
    }
    // An archive participates in history, CSV and reporting only. It never
    // supplies a balance or breaks a carry chain across inactive months.
    period = { id: generateId(), yearMonth: when.day.slice(0,7), historyOnly: true,
      opening: null, carryover: 0, added: 0 };
    data.periods = [...data.periods, period];
  }
  tx.periodId = period.id;
  tx.localDate = when.day;
  tx.spentTime = when.time || null;
  delete tx.occurredAt;
  tx.eligibleAt = computeEligibleAt(when.day);
  return { ok: true };
}

function makeReviewAnswer(choice, now, source) {
  const answer = choice === 'forgotten' ? { status: 'forgotten' } : { status: 'answered', value: choice };
  return { ...answer, answeredAt: now.toISOString(), needsReview: false, source };
}

// Reconcile in chronological order on a private candidate. Older wallets only
// saved the transferred amount. Treat it as a cap, never infer consent to increase.
function planCarry(data, candidate) {
  const ordered = candidate.periods.filter(p => !p.historyOnly)
    .sort((a,b) => a.yearMonth.localeCompare(b.yearMonth));
  const changes = [];
  const replacements = new Map();
  const totals = transactions => {
    const sums = new Map();
    for (const tx of transactions) {
      if (!tx.deletedAt) sums.set(tx.periodId, (sums.get(tx.periodId) || 0) + tx.amount);
    }
    return sums;
  };
  const oldSpend = totals(data.transactions);
  const newSpend = totals(candidate.transactions);
  let previous;
  for (const p of ordered) {
    const oldBalance = p.opening + p.added + p.carryover - (oldSpend.get(p.id) || 0);
    let carry = p.carryover;
    if (previous && previous.changed) {
      const available = Math.max(0, previous.balance);
      carry = p.carryMode === 'full' ? available : Math.min(p.carryLimit ?? p.carryover, available);
    }
    const balance = p.opening + p.added + carry - (newSpend.get(p.id) || 0);
    if (!Number.isSafeInteger(balance) || !Number.isSafeInteger(p.opening + p.added + carry)) {
      return { ok: false, error: '金額が大きすぎます。支出と予算を確認してください。' };
    }
    if (balance < 0 && balance < oldBalance) {
      return { ok: false, error: `${walletMonthLabel(p.yearMonth)}の残高が不足します（${formatCurrency(-balance)}円）。金額か支出日を確認してください。` };
    }
    if (p.carryover !== carry) {
      changes.push(`${walletMonthLabel(p.yearMonth)}の繰り越し　${formatCurrency(p.carryover)}円 → ${formatCurrency(carry)}円\n残高　${formatCurrency(oldBalance)}円 → ${formatCurrency(balance)}円`);
      const replacement = { ...p, carryover: carry };
      if (p.carryMode !== 'full') replacement.carryLimit = p.carryLimit ?? p.carryover;
      replacements.set(p.id, replacement);
    }
    previous = { balance, changed: balance !== oldBalance };
  }
  return { ok: true, changes, periods: candidate.periods.map(p => replacements.get(p.id) || p) };
}

function commitExpense(data, candidate, persist = saveData, approve = message => window.confirm(message)) {
  const plan = planCarry(data, candidate);
  if (!plan.ok) return plan;
  if (plan.changes.length && !approve('後の月にも変更を反映しますか？\n\n' + plan.changes.join('\n\n'))) {
    return { ok: false, cancelled: true, error: '変更をキャンセルしました。' };
  }
  const result = persist({ ...candidate, periods: plan.periods });
  if (!result.ok) return result;
  data.transactions = candidate.transactions;
  data.periods = plan.periods;
  return { ok: true, carryChanged: !!plan.changes.length };
}

function saveDatedEdit(data, original, edit, now, persist, approve = message => window.confirm(message)) {
  const tx = { ...original, amount: edit.amount, categoryId: edit.categoryId, memo: edit.memo, updatedAt: now.toISOString() };
  const candidate = { ...data, transactions: data.transactions.map(t => t === original ? tx : t) };
  const when = edit.when;
  const dayChanged = when && when.day !== original.localDate;
  const timingChanged = dayChanged || (when && (when.time || null) !== expenseTime(original));
  const sat = getSatisfactionObj(original);
  let reset = (original.amount !== edit.amount || original.categoryId !== edit.categoryId) && sat.status !== 'forgotten';
  if (timingChanged) {
    const valid = validateExpenseWhen(when, now);
    if (!valid.ok) return valid;
    const dated = dateTransaction(candidate, tx, when, now);
    if (!dated.ok) return dated;
    if (sat.status !== 'pending' && (!sat.answeredAt || +new Date(computeEligibleAt(when.day)) > Date.parse(sat.answeredAt))) {
      reset = true;
    }
  }
  if (reset) {
    if (timingChanged && sat.status !== 'pending' && !approve('この変更を保存すると、以前の振り返り回答を取り消します。もう一度振り返りますか？')) {
      return { ok: false, cancelled: true, error: '変更をキャンセルしました。' };
    }
    tx.satisfaction = { status: 'pending', value: null, answeredAt: null, needsReview: true };
  }
  if (dayChanged || (reset && sat.status !== 'pending')) tx.reviewFrom = tx.updatedAt;
  const result = commitExpense(data, candidate, persist, approve);
  return { ...result, satisfactionReset: reset };
}

function setExpenseDeleted(data, tx, deleted, persist = saveData, approve) {
  const now = new Date().toISOString();
  const changed = { ...tx, deletedAt: deleted ? now : null, updatedAt: now };
  if (!deleted && tx.localDate < expenseDay()) changed.reviewFrom = now;
  return commitExpense(data, { ...data, transactions: data.transactions.map(t => t === tx ? changed : t) }, persist, approve);
}
