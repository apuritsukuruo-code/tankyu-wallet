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
    if (!validExpenseTime(time)) return { ok: false, error: '時と分を両方選ぶか、「時刻不明」を選んでください。' };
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
  const due = scheduledReview(tx);
  return !!due && (due <= expenseDay(now) ||
    (demoMode && tx.practiceReady && !tx.decision && Date.parse(tx.eligibleAt) <= +now));
}

function expensePeriod(data, day) {
  return data.periods.find(p => p.yearMonth === day.slice(0, 7));
}

function dateTransaction(data, tx, when, now) {
  let period = expensePeriod(data, when.day);
  if ((!period || period.historyOnly) && when.day === expenseDay(now)) {
    return { ok: false, error: '今日の支出を記録するには、ホームで財布にお金を入れてください。' };
  }
  if (!period) {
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
  tx.reviewDays = when.days ?? tx.reviewDays ?? 1;
  tx.firstDue = tx.reviewDays ? calendarPlus(when.day,tx.reviewDays) : null;
  tx.eligibleAt = computeEligibleAt(when.day,tx.reviewDays);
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
  if (edit.when && 'photoId' in edit.when) {
    if (edit.when.photoId) tx.photoId=edit.when.photoId;
    else delete tx.photoId;
  }
  const candidate = { ...data, transactions: data.transactions.map(t => t === original ? tx : t) };
  const when = edit.when;
  const dayChanged = when && when.day !== original.localDate;
  const intervalChanged = when && isInterval(when.days) && when.days !== (original.reviewDays ?? 1);
  const timingChanged = intervalChanged || dayChanged || (when && (when.time || null) !== expenseTime(original));
  const sat = getSatisfactionObj(original);
  let reset = (original.amount !== edit.amount || original.categoryId !== edit.categoryId) && sat.status !== 'forgotten';
  if (when) {
    const valid = validateExpenseWhen(when, now);
    if (!valid.ok) return valid;
  }
  if (timingChanged) {
    const dated = dateTransaction(candidate, tx, when, now);
    if (!dated.ok) return dated;
    const first = original.decision?.history[0];
    if ((dayChanged || intervalChanged) && (first || sat.status !== 'pending') &&
        (!tx.firstDue || (first ? tx.firstDue > first.day : !sat.answeredAt || +new Date(tx.eligibleAt) > Date.parse(sat.answeredAt)))) {
      reset = true;
    }
  }
  if (reset) {
    if ((timingChanged || original.decision) && (sat.status !== 'pending' || original.decision) && !approve('この変更を保存すると、以前の振り返り回答を取り消します。もう一度振り返りますか？')) {
      return { ok: false, cancelled: true, error: '変更をキャンセルしました。' };
    }
    delete tx.decision;
    tx.satisfaction = { status: 'pending', value: null, answeredAt: null, needsReview: true };
  }
  if (dayChanged || intervalChanged || (reset && (original.decision || sat.status !== 'pending'))) tx.reviewFrom = tx.updatedAt;
  const result = commitExpense(data, candidate, persist, approve);
  return { ...result, satisfactionReset: reset };
}

function setExpenseDeleted(data, tx, deleted, persist = saveData, approve) {
  const now = new Date().toISOString();
  const changed = { ...tx, deletedAt: deleted ? now : null, updatedAt: now };
  if (!deleted && tx.localDate < expenseDay()) changed.reviewFrom = now;
  return commitExpense(data, { ...data, transactions: data.transactions.map(t => t === tx ? changed : t) }, persist, approve);
}

function expenseDayLabel(day) {
  if (!validExpenseDay(day)) return '';
  const [y,m,d] = day.split('-').map(Number);
  return `${y}年${m}月${d}日（${'日月火水木金土'[new Date(y,m-1,d,12).getDay()]}）`;
}

function expenseWeek(day) {
  const [year,month,date] = day.split('-').map(Number);
  const monday = new Date(year,month-1,date,12);
  monday.setDate(date - (monday.getDay()+6)%7);
  return expenseDay(monday);
}

function historyDateDetails(tx, totals) {
  const stamp = recordedStamp(tx);
  const purchase = expenseTime(tx);
  return `<details class="expense-details">
    <summary>${tx.photoId ? '写真・日時' : '日時の詳細'}</summary>${photoButton(tx)}
    <p>支出日　${expenseDayLabel(tx.localDate)}${purchase ? ' ' + purchase : ''}</p>
    ${stamp ? `<p>記録日時　${stamp.slice(0,16).replaceAll('-', '/')}</p>` : ''}
    ${totals ? `<p>この日の支出　${formatCurrency(totals.day)}円</p>
    <p>この週の支出（月〜日）　${formatCurrency(totals.week)}円</p>` : ''}
  </details>`;
}

// The same fields are used in the regular form, quick sheet and history editor.
// Never store a relative label ("yesterday") in a draft or a template.
function bindExpenseWhen(form, initial = {}, original = null, templateCategory = '') {
  let openedOn = initial.openedOn || expenseDay();
  let answer = initial.answer ?? null;
  let choice = initial.choice ?? null;
  const numbers = count => Array.from({ length: count }, (_, n) =>
    `<option>${String(n).padStart(2, '0')}</option>`).join('');
  const group = document.createElement('fieldset');
  group.className = 'expense-when';
  group.innerHTML = `<legend class="field__label">支出日</legend>
    <div class="day-options">
      <button type="button" data-day="today">今日</button>
      <button type="button" data-day="yesterday">昨日</button>
      <label class="calendar-option">${walletIcon('calendar')}日付を指定
        <input class="expense-date" type="date" aria-label="支出日を指定">
      </label>
    </div>
    <div class="day-caption">
      <span class="expense-date-text" aria-live="polite"></span>
      <button type="button" class="time-open" aria-expanded="false">${walletIcon('update')}時刻を指定</button>
    </div>
    <div class="time-row" hidden>
      <div>支出時刻（任意）
        <div class="time-selects">
          <select aria-label="支出時刻の時" class="expense-hour"><option value="">--</option>${numbers(24)}</select>時
          <select aria-label="支出時刻の分" class="expense-minute"><option value="">--</option>${numbers(60)}</select>分
        </div>
      </div>
      <button class="time-clear" type="button">時刻不明</button>
    </div>
    <p class="period-hint" hidden></p>
    <details class="entry-timing">
      <summary><span class="timing-summary"></span><span>変更</span></summary>
      ${intervalPicker(original ? original.reviewDays ?? 1 : initial.override, original ? '' : 'カテゴリー・全体設定に従う')}
    </details>
    ${original ? '' : `<div class="at-entry" hidden>
      <p>${decisionQuestion} <span>（任意）</span></p>
      <div class="review-card__answers" role="group" aria-label="購入判断">
        ${decisionChoices.map(([v,label]) => `<button type="button" class="review-ans-btn"
          data-choice="${v}" aria-pressed="false">${label}</button>`).join('')}
      </div>
      ${retryPicker(initial.next)}
      <details class="entry-satisfaction"><summary>満足度を追加（任意）</summary>
        <div class="review-card__answers" role="group" aria-label="この支出に満足していますか？">
          ${reviewChoices.slice(0,3).map(([v,label]) => `<button type="button" class="review-ans-btn"
            data-rating="${v}" aria-pressed="false">${label}</button>`).join('')}
        </div></details>
      <p class="answer-hint">あとから振り返ることもできます。</p>
    </div>`}
    <p class="field__error when-error" role="alert" hidden></p>`;
  const get = selector => group.querySelector(selector);
  const day = get('.expense-date');
  const hours = get('.expense-hour'), minutes = get('.expense-minute');
  function readTime() {
    return hours.value || minutes.value ? hours.value + ':' + minutes.value : null;
  }
  function setTime(value) {
    const [hour, minute] = (value || ':').split(':');
    hours.value = hour;
    minutes.value = minute;
  }
  const timeButton = get('.time-open');
  const panel = get('.time-row');
  const hint = get('.period-hint');
  const rating = get('.at-entry');
  const quick = !!form.closest('#quick-sheet');
  const target = form.querySelector('.edit-form__actions, #quick-save, #spend-submit-btn');
  target.before(group);
  if(!quick) bindPhotoEntry(form,get('.entry-timing'),original,initial.photoDraft);
  day.defaultValue = original?.localDate || (initial.batch && initial.day) || expenseDay();
  day.value = initial.day ?? day.defaultValue;
  const defaultTime = original ? expenseTime(original) : null;
  setTime(initial.time ?? defaultTime);
  panel.hidden = !readTime();
  const interval = get('.review-interval');
  const retry = rating && bindRetry(group);
  const override = () => interval.value === '' ? null : Number(interval.value);
  const currentDays = () => reviewInterval(appData,form.querySelector('[data-cat][aria-pressed=true]')?.dataset.cat ||
    form.querySelector('#quick-category')?.value || templateCategory || initial.draftCategory,override());
  interval.onchange = render;
  form.addEventListener('click',event=>{ if (event.target.closest('[data-cat]')) render(); });
  form.querySelector('#quick-category')?.addEventListener('change',render);
  const read = () => ({ day: day.value, time: readTime(), openedOn, days: currentDays(),override:override(),
    choice: rating && !rating.hidden ? choice : null,
    next: choice === 'unsure' ? retry() : null,
    answer: rating && !rating.hidden ? answer : null });
  form.readWhen = read;
  group.addEventListener('input', () => {
    if (original) document.getElementById('edit-gen-err-' + original.id).hidden = true;
    else if (quick) document.getElementById('quick-error').textContent = '';
    else hideSummary('spend-error-summary', 'spend-error-list');
  });
  function render() {
    const now = new Date(), today = expenseDay(now), previous = dayBefore(now);
    day.max = today;
    const past = validExpenseDay(day.value) && day.value < today;
    const custom = day.value !== today && day.value !== previous;
    get('[data-day=today]').setAttribute('aria-current', String(day.value === today));
    get('[data-day=yesterday]').setAttribute('aria-current', String(day.value === previous));
    get('.calendar-option').classList.toggle('selected', custom);
    get('.expense-date-text').textContent = expenseDayLabel(day.value) || '日付を選んでください';
    timeButton.setAttribute('aria-expanded', String(!panel.hidden));
    const selectedTime = readTime();
    group.toggleAttribute('data-time-edited', selectedTime !== defaultTime);
    timeButton.lastChild.textContent = panel.hidden ? (selectedTime || '時刻を指定') : '閉じる';
    const period = expensePeriod(appData, day.value);
    const funded = period && !period.historyOnly;
    const available = funded ? calcBalance(appData, period.id) : null;
    const other = day.value.slice(0,7) !== getLocalYearMonth(now);
    hint.hidden = !past || (!other && funded);
    hint.textContent = funded ? `${walletMonthLabel(period.yearMonth)}の残高　${formatCurrency(available)}円` :
      (other ? 'この月は予算未設定です。履歴と集計だけに記録します。' :
        '今月の予算は未設定です。財布にお金を入れると、この支出も差し引かれます。');
    if (!original && !quick) {
      form.querySelector('#spend-amount-hint').textContent = !funded || other ? '' : '1〜' + formatCurrency(available) + '円';

      const batch = document.querySelector('.batch-day');
      if (batch) batch.textContent = expenseDayLabel(day.value);
    }
    const days = currentDays();
    const due = days && validExpenseDay(day.value) ? calendarPlus(day.value,days) : null;
    get('.timing-summary').textContent = due ? '振り返り　' + intervalLabel(days) + '（' + Number(due.slice(5,7)) + '月' + Number(due.slice(8)) + '日）' : days ? '振り返り' : '振り返り対象外';
    interval.toggleAttribute('data-interval-edited',override() !== (original ? original.reviewDays ?? 1 : null));
    if (rating) {
      rating.hidden = !due || due > today;
      if (rating.hidden) answer = choice = null;
      rating.querySelectorAll('[data-rating]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.rating === String(answer))));
      rating.querySelectorAll('[data-choice]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.choice === choice)));
      get('.retry-choice').hidden = choice !== 'unsure';
      get('.entry-satisfaction').hidden = choice === 'forgotten';
      if (choice === 'forgotten') answer = null;
    }
    const valid = validateExpenseWhen(read(), now);
    const error = get('.when-error');
    error.hidden = valid.ok;
    error.textContent = valid.error || '';
  }
  function choose(value) {
    openedOn = expenseDay();
    if (value !== day.value || value === openedOn) answer = choice = null;
    if (value !== day.value) {
      setTime(null);
      panel.hidden = true;
    }
    day.value = value;
    render();
    day.dispatchEvent(new Event('input', { bubbles: true }));
  }
  get('[data-day=today]').onclick = () => choose(expenseDay());
  get('[data-day=yesterday]').onclick = () => choose(dayBefore(new Date()));
  day.onfocus = () => { day.max = expenseDay(); };
  day.onclick = () => {
    if (day.showPicker) {
      try { day.showPicker(); } catch { /* Native control remains usable on Safari. */ }
    }
  };
  day.onchange = () => {
    openedOn = expenseDay();
    setTime(null);
    panel.hidden = true;
    answer = choice = null;
    render();
  };
  timeButton.onclick = () => {
    if (!panel.hidden && readTime() && !validExpenseTime(readTime())) return;
    panel.hidden = !panel.hidden;
    render();
    if (!panel.hidden) hours.focus();
  };
  hours.onchange = minutes.onchange = render;
  get('.time-clear').onclick = () => {
    setTime(null);
    panel.hidden = true;
    render();
    hours.dispatchEvent(new Event('input', { bubbles: true }));
    timeButton.focus();
  };
  rating?.querySelectorAll('[data-choice]').forEach(button=>{
    button.onclick=()=>{
      choice = choice === button.dataset.choice ? null : button.dataset.choice;
      render();
      day.dispatchEvent(new Event('input',{bubbles:true}));
    };
  });
  rating?.querySelectorAll('[data-rating]').forEach((button, i) => {
    button.onclick = () => {
      const choice = reviewChoices[i][0];
      answer = choice === answer ? null : choice;
      render();
      day.dispatchEvent(new Event('input', { bubbles: true }));
    };
  });
  render();
}

function showBatchEntry(tx, carryChanged) {
  renderSpendScreen(calcBalance(appData));
  const banner = document.createElement('div');
  banner.className = 'batch-banner';
  banner.innerHTML = `<strong>連続入力　<span class="batch-day"></span></strong>
    <p role="status">${formatCurrency(tx.amount)}円を記録しました${carryChanged ? '。繰り越しも更新しました' : ''}</p>`;
  document.querySelector('.balance-hint').before(banner);
  document.getElementById('spend-back-btn').textContent = '終了';
  document.getElementById('spend-back-btn').setAttribute('aria-label', '連続入力を終了してホームへ戻る');
  window.scrollTo(0, 0);
  bindSpendEvents({ day: tx.localDate, batch: true });
}

function showReviewShortcut(tx) {
  const toast = walletNotice.toast;
  const button = document.createElement('button');
  button.className = 'review-now';
  button.type = 'button';
  button.textContent = '振り返る';
  button.onclick = () => {
    if (undoState?.txId !== tx.id || !confirmWalletDiscard()) return;
    const pending = getPendingReviews(appData, new Date());
    const ordered = [...pending.filter(t => t.id === tx.id), ...pending.filter(t => t.id !== tx.id)];
    clearUndoState();
    sessionSkipped.clear();
    if (!demoMode) history.replaceState(history.state, '', reviewRoute);
    reviewSession = newReviewSession(ordered);
    showPendingReview(true);
  };
  toast.insertBefore(button, toast.lastChild);
}
