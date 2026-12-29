'use strict';

// Templates never contain a transaction ID, date, answer, or reminder state.
function entryTemplate({ memo, amount, categoryId }) {
  return { memo, amount, categoryId };
}

function templateKey(item) {
  return JSON.stringify([item.categoryId, item.memo, item.amount]);
}

function validEntryTemplate(item) {
  return item && typeof item.memo === 'string' && item.memo.length <= MEMO_MAX_LENGTH &&
    typeof item.categoryId === 'string' && /^[\w-]{1,100}$/.test(item.categoryId) &&
    Number.isInteger(item.amount) && item.amount > 0 && item.amount <= AMOUNT_MAX;
}

function validEntrySettings(entry) {
  if (entry === undefined) return true;
  return !!entry && typeof entry === 'object' && !Array.isArray(entry) &&
    ['quick', 'suggestions', 'amounts'].every(k => entry[k] === undefined || typeof entry[k] === 'boolean') &&
    ['favorites', 'hidden'].every(k => entry[k] === undefined ||
      (Array.isArray(entry[k]) && entry[k].every(validEntryTemplate) &&
        new Set(entry[k].map(templateKey)).size === entry[k].length));
}

// Existing wallets start with the defaults in memory, without an upgrade write.
function entrySettings(data) {
  const entry = data.settings.entry;
  return { quick: true, suggestions: true, amounts: true, favorites: [], hidden: [],
    ...(validEntrySettings(entry) ? entry : {}) };
}

function saveEntrySettings(data, next, persist = saveData) {
  if (!validEntrySettings(next)) return { ok: false, error: '同じ内容のお気に入りがないか確認してください。' };
  const settings = { ...data.settings, entry: next };
  const result = persist({ ...data, settings });
  if (result.ok) data.settings = settings;
  return result;
}

// Group exact repeats first. For a named purchase show only its highest-ranking price.
// Unnamed payments instead use the combination of category and amount.
function quickChoices(data, now = new Date()) {
  const prefs = entrySettings(data);
  const available = new Set(data.categories.filter(c => !c.hidden).map(c => c.id));
  const hidden = new Set(prefs.hidden.map(templateKey));
  const groups = new Map();
  const cutoff = new Date(now);
  cutoff.setDate(cutoff.getDate() - 30);
  for (const tx of data.transactions) {
    if (tx.deletedAt != null || !available.has(tx.categoryId) || !validEntryTemplate(tx)) continue;
    const key = templateKey(tx);
    if (hidden.has(key)) continue;
    const at = Date.parse(tx.createdAt || tx.occurredAt || tx.localDate);
    const row = groups.get(key) || { ...entryTemplate(tx), recent: 0, count: 0, last: 0 };
    if (at >= cutoff && at <= now) row.recent++;
    row.count++;
    row.last = Math.max(row.last, at || 0);
    groups.set(key, row);
  }
  const ranked = [...groups.values()].filter(row => row.count >= 2).sort((a,b) =>
    b.recent - a.recent || (!a.recent && b.count - a.count) || b.last - a.last || b.count - a.count);
  const favorites = prefs.favorites.filter(item => available.has(item.categoryId));
  const groupId = item => item.memo.trim() ? JSON.stringify([item.categoryId, item.memo]) : templateKey(item);
  const used = new Set(favorites.map(groupId));
  const automatic = [];
  for (const item of ranked) {
    if (used.has(groupId(item))) continue;
    used.add(groupId(item));
    automatic.push(entryTemplate(item));
  }
  return { favorites, automatic };
}

function quickTitle(data, item) {
  return item.memo.trim() ? item.memo : walletCategoryName(data, item);
}

function quickHomeHtml(data) {
  if (!entrySettings(data).quick) return '';
  const { favorites, automatic } = quickChoices(data);
  const items = favorites.concat(automatic).slice(0, 3);
  if (!items.length) return '';
  return `<section class="quick-home" aria-labelledby="quick-heading">
    <div class="quick-header"><h2 id="quick-heading">よく使う支出</h2>
      <button type="button" id="quick-manage">一覧・管理 ${walletIcon('next')}</button>
    </div>
    <div class="quick-grid">${items.map((item,i) => `
      <button type="button" class="quick-choice" data-index="${i}" aria-haspopup="dialog">
        <span>${escapeWalletHtml(quickTitle(data,item))}</span>
        <strong>${formatCurrency(item.amount)}円</strong>
      </button>`).join('')}</div>
  </section>`;
}

// Only the standard ledger path creates and persists transactions.
function recordWalletExpense(rawAmount, categoryId, memo) {
  const now = new Date();
  if (activeMonth !== getLocalYearMonth(now)) {
    return { ok: false, error: '月が替わりました。ホームで今月の財布を確認してください。' };
  }
  const period = getCurrentPeriod(appData, now);
  if (!period) return { ok: false, error: 'ホームで今月の財布にお金を入れてください。' };
  const before = calcBalance(appData, period.id);
  const result = validateTransaction(rawAmount, categoryId, memo, before, appData);
  if (!result.ok) return result;
  const tx = createTransaction(period.id, result.amount, result.categoryId, result.memo, now);
  const transactions = [...appData.transactions, tx];
  const saved = saveData({ ...appData, transactions });
  if (!saved.ok) return saved;
  appData.transactions = transactions;
  pendingAnimation = preparePayment(period, before, tx.amount, calcBalance(appData, period.id));
  return { ok: true, tx };
}

function completeWalletExpense(tx) {
  showUndoToast(formatCurrency(tx.amount) + '円を記録しました', tx.id, 'spend');
  closeSpendScreen();
  window.scrollTo(0, 0);
}
