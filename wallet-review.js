'use strict';

// A forgotten expense has an answer time but no numerical satisfaction value.
const reviewChoices = [
  [3, '満足している', 'positive'],
  [2, 'どちらともいえない', 'neutral'],
  [1, '満足していない', 'negative'],
  ['forgotten', '覚えていない', 'forgotten'],
];

function saveReview(data, id, choice, save = saveData) {
  const tx = findTransaction(data.transactions, id);
  if (!tx || tx.deletedAt != null || !reviewChoices.some(([value]) => choice === value)) {
    return { ok: false, error: '支出と回答を確認してください。' };
  }
  const answer = choice === 'forgotten' ? { status: 'forgotten' } : { status: 'answered', value: choice };
  const changed = { ...tx, satisfaction: { ...answer, answeredAt: new Date().toISOString(), needsReview: false } };
  const transactions = data.transactions.map(item => item === tx ? changed : item);
  const result = save({ ...data, transactions });
  if (result.ok) data.transactions = transactions;
  return result;
}

function compareExpenseDate(a, b) {
  return (b.occurredAt || b.localDate).localeCompare(a.occurredAt || a.localDate);
}

// In this app a new entry sets occurredAt and createdAt to the same instant.
// Only distinct, explicit occurrence times can identify an earlier purchase.
function reviewTime(tx) {
  const hasTime = value => typeof value === 'string' && /T\d\d:\d\d/.test(value) && Number.isFinite(Date.parse(value));
  const occurred = hasTime(tx.occurredAt);
  const created = hasTime(tx.createdAt);
  if (!occurred && !created) return null;
  const purchase = occurred && created && Date.parse(tx.occurredAt) !== Date.parse(tx.createdAt);
  const date = new Date(purchase || !created ? tx.occurredAt : tx.createdAt);
  const offset = Number.isInteger(tx.timezoneOffsetMinutes) ? tx.timezoneOffsetMinutes : date.getTimezoneOffset();
  const local = new Date(+date - offset * 60000);
  if (!Number.isFinite(+local)) return null;
  return { label: purchase ? '支出時刻' : '記録時刻', time: local.toISOString().slice(11, 19) };
}

function reviewDate(tx, now) {
  const [y, m, d] = tx.localDate.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  const days = (Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) - Date.UTC(y, m - 1, d)) / 86400000;
  const relative = days === 1 ? '昨日・' : days >= 2 && days <= 6 ? days + '日前・' : '';
  const year = now.getFullYear() === y ? '' : y + '年';
  return relative + year + m + '月' + d + '日（' + '日月火水木金土'[date.getDay()] + '）';
}

function reviewMemoSuggestions(data, category) {
  const entries = new Map();
  for (const tx of data.transactions) {
    if (tx.deletedAt != null || !tx.memo?.trim() || /[\r\n]/.test(tx.memo)) continue;
    const entry = entries.get(tx.memo) || { memo: tx.memo, same: false, frequency: 0, last: 0 };
    const same = !!category && tx.categoryId === category;
    if (same && !entry.same) {
      entry.same = true;
      entry.frequency = entry.last = 0;
    }
    if (entry.same === same) {
      entry.frequency++;
      entry.last = Math.max(entry.last, Date.parse(tx.createdAt || tx.occurredAt || tx.localDate) || 0);
    }
    entries.set(tx.memo, entry);
  }
  return [...entries.values()].sort((a, b) => b.same - a.same || b.last - a.last || b.frequency - a.frequency)
    .slice(0, 4).map(entry => entry.memo);
}

function bindMemoSuggestions(form, data, category) {
  const input = form.querySelector('#spend-memo-input');
  const list = form.querySelector('#memo-suggestions');
  const clear = () => { list.hidden = true; list.replaceChildren(); };
  function refresh() {
    clear();
    if (input.value || document.activeElement !== input) return;
    for (const memo of reviewMemoSuggestions(data, category())) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = memo;
      button.addEventListener('pointerdown', e => e.preventDefault());
      button.onclick = () => {
        if (input.value) return;
        input.value = memo;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.focus();
      };
      list.append(button);
    }
    list.hidden = !list.childElementCount;
  }
  input.addEventListener('focus', refresh);
  input.addEventListener('input', refresh);
  list.parentElement.addEventListener('focusout', e => {
    if (!list.parentElement.contains(e.relatedTarget)) clear();
  });
}
