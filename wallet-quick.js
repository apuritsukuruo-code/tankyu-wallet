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

function homeTemplates(data) {
  if (!entrySettings(data).quick || calcBalance(data) <= 0) return [];
  const { favorites, automatic } = quickChoices(data);
  return favorites.concat(automatic).slice(0, 3);
}

function quickHomeHtml(data, items) {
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
function recordWalletExpense(rawAmount, categoryId, memo, when = {}, continuing = false) {
  const now = new Date();
  const today = expenseDay(now);
  const selection = { day: today, ...when };
  const valid = validateExpenseWhen(selection, now);
  if (!valid.ok) return valid;
  const period = expensePeriod(appData, selection.day);
  const current = getCurrentPeriod(appData, now);
  const before = calcBalance(appData, current?.id);
  const available = !period || period.historyOnly ? AMOUNT_MAX : calcBalance(appData, period.id);
  const result = validateTransaction(rawAmount, categoryId, memo, available, appData);
  if (!result.ok) return result;
  const tx = createTransaction(period?.id, result.amount, result.categoryId, result.memo, now);
  if (selection.photoId) tx.photoId = selection.photoId;
  const candidate = { ...appData, transactions: [...appData.transactions, tx] };
  selection.days = reviewInterval(appData, categoryId, selection.days);
  const dated = dateTransaction(candidate, tx, selection, now);
  if (!dated.ok) return dated;
  if (expenseReady(tx,now) && !selection.choice && selection.answer != null) {
    if (!reviewChoices.some(([v]) => selection.answer === v)) return { ok: false, error: '回答を確認してください。' };
    tx.satisfaction = makeReviewAnswer(selection.answer, now, 'at-entry');
  }
  if (expenseReady(tx,now) && selection.choice) {
    const row = withDecision(tx,{value:selection.choice,next:selection.next,rating:selection.answer,source:'at-entry'},now);
    if (!row) return {ok:false,error:'再評価する日を選んでください。'};
    Object.assign(tx,row);
  }
  const saved = commitExpense(appData, candidate);
  if (!saved.ok) return saved;
  pendingAnimation = !continuing && current && period === current ?
    preparePayment(current, before, tx.amount, calcBalance(appData)) : null;
  return { ...saved, tx };
}

function completeWalletExpense(tx, carryChanged) {
  const ready = expenseReady(tx,new Date());
  const feedback = [formatCurrency(tx.amount) + '円を記録しました'];
  if (carryChanged) feedback.push('繰り越しを更新しました');
  if (ready) feedback.push('今すぐ振り返れます');
  showUndoToast(feedback.join('。'), tx.id, 'spend');
  if (ready) showReviewShortcut(tx);
  closeSpendScreen();
  window.scrollTo(0, 0);
}

function bindHomeTemplates(items) {
  document.getElementById('quick-manage')?.addEventListener('click', () => openQuickSheet());
  document.querySelectorAll('.quick-choice').forEach(button => {
    button.onclick = () => openQuickSheet(items[button.dataset.index]);
  });
}

function bindEntrySettings() {
  document.getElementById('entry-manage').onclick = () => openQuickSheet();
  document.querySelectorAll('[data-entry]').forEach(toggle => {
    const key = toggle.dataset.entry;
    toggle.checked = entrySettings(appData)[key];
    toggle.onchange = () => {
      const saved = saveEntrySettings(appData, { ...entrySettings(appData), [key]: toggle.checked });
      if (!saved.ok) {
        toggle.checked = !toggle.checked;
        showWalletError(saved.error);
      }
    };
  });
}

function offerFavorite(toast, txId) {
  const item = entryTemplate(findTransaction(appData.transactions, txId));
  if (entrySettings(appData).favorites.some(f => templateKey(f) === templateKey(item))) return;
  const star = document.createElement('button');
  star.type = 'button';
  star.className = 'quick-star';
  star.setAttribute('aria-label', 'お気に入りに追加');
  star.innerHTML = walletIcon('star');
  star.onclick = () => {
    if (undoState?.txId === txId && star.isConnected) openQuickSheet(item, true);
  };
  toast.insertBefore(star, toast.lastChild);
}

function bindEntryAmount(input, selectOnTap = false) {
  input.enterKeyHint = 'done';
  input.onkeydown = event => {
    if (event.key === 'Enter' && !event.isComposing) {
      event.preventDefault();
      input.blur();
    }
  };
  if (selectOnTap) {
    input.onfocus = () => input.select();
    input.onclick = () => { input.select(); input.onclick = null; };
  }
  input.onblur = () => {
    const value = validateAmount(input.value);
    if (value.ok) input.value = formatCurrency(value.value);
  };
}

// One native dialog owns all views. Rows keep the exact template that was displayed.
function openQuickSheet(item, favorite = false) {
  if (document.getElementById('quick-sheet') || !confirmWalletDiscard() || refreshWalletMonth()) return;
  const data = appData;
  const sheet = document.createElement('dialog');
  sheet.id = 'quick-sheet';
  sheet.setAttribute('aria-labelledby', 'quick-title');
  getAppRoot().append(sheet);
  const get = selector => sheet.querySelector(selector);
  const viewport = window.visualViewport;
  function resize() {
    if (!viewport) return;
    sheet.style.setProperty('--available', viewport.height + 'px');
    sheet.style.bottom = Math.max(0, innerHeight - viewport.height - viewport.offsetTop) + 'px';
  }
  function close() {
    sheet.close();
    sheet.remove();
  }
  function refreshHome() {
    const anchor = document.querySelector('.home-page #add-funds-dialog');
    if (!anchor || appData !== data) return;
    document.querySelector('.quick-home')?.remove();
    const items = homeTemplates(data);
    anchor.insertAdjacentHTML('afterend', quickHomeHtml(data, items));
    bindHomeTemplates(items);
  }
  function canDiscard() {
    return !get('form[data-dirty]') || window.confirm('入力中の変更を破棄しますか？');
  }
  function view(title, html) {
    sheet.innerHTML = `<header class="quick-header">
      <h2 id="quick-title" tabindex="-1">${escapeWalletHtml(title)}</h2>
      <button type="button" id="quick-close">閉じる</button>
      </header>${html}<p role="alert" class="field__error" id="quick-error"></p>`;
    get('#quick-close').onclick = () => {
      if (canDiscard()) close();
    };
    sheet.scrollTop = 0;
    get('#quick-title').focus({ preventScroll: true });
  }
  function error(message) {
    get('#quick-error').textContent = message;
    get('#quick-error').scrollIntoView({ block: 'nearest' });
  }
  function update(patch) {
    if (!sheet.open || data !== appData) return;
    const saved = saveEntrySettings(data, { ...entrySettings(data), ...patch });
    if (!saved.ok) return error(saved.error);
    refreshHome();
    manage();
  }

  function manage() {
    const { favorites, hidden } = entrySettings(data);
    const { automatic } = quickChoices(data);
    view('よく使う支出', `<div class="quick-header"><h3>お気に入り</h3>
      <button type="button" id="favorite-add">${walletIcon('add')}追加</button></div>
      <div id="favorite-list"></div>
      ${!favorites.length ? '<p>いつもの支出を登録すると、ホームからすぐに記録できます。</p>' : ''}
      ${automatic.length ? '<h3>履歴からの候補</h3><div id="auto-list"></div>' : ''}
      ${hidden.length ? '<details><summary>非表示の候補</summary><div id="hidden-list"></div></details>' : ''}`);
    get('#favorite-add').onclick = () => editor({ amount: '', categoryId: '', memo: '' }, 'favorite');
    function row(parent, template, action) {
      const line = document.createElement('div');
      line.className = 'quick-row';
      const available = walletCategoryAllowed(data, template.categoryId);
      const category = available ? walletCategoryName(data, template) : 'カテゴリーを選び直してください';
      const label = document.createElement(action ? 'button' : 'span');
      label.innerHTML = `<strong>${escapeWalletHtml(quickTitle(data,template))}</strong>
        <small>${formatCurrency(template.amount)}円　${escapeWalletHtml(category)}</small>`;
      if (action) label.onclick = action;
      line.append(label);
      get(parent).append(line);
      return (text, run, icon, disabled = false) => {
        const button = document.createElement('button');
        button.disabled = disabled;
        button.setAttribute('aria-label', quickTitle(data, template) + 'を' + text);
        if (icon) button.innerHTML = walletIcon(icon);
        else button.textContent = text;
        button.onclick = run;
        line.append(button);
      };
    }
    favorites.forEach((f, i) => {
      const edit = () => editor(f, 'favorite', i);
      const add = row('#favorite-list', f, walletCategoryAllowed(data, f) ? () => editor(f) : edit);
      const move = j => {
        const ordered = favorites.slice();
        [ordered[i], ordered[j]] = [ordered[j], ordered[i]];
        const scroll = sheet.scrollTop;
        update({ favorites: ordered });
        sheet.scrollTop = scroll;
      };
      add('上へ', () => move(i - 1), 'up', !i);
      add('下へ', () => move(i + 1), 'down', i === favorites.length - 1);
      add('編集', edit, 'pen');
    });
    automatic.forEach(f => row('#auto-list', f, () => editor(f))('非表示', () =>
      update({ hidden: [...hidden, f] })));
    hidden.forEach((f, i) => row('#hidden-list', f)('再表示', () =>
      update({ hidden: hidden.filter((_, j) => i !== j) })));
  }

  function editor(template, mode = 'confirm', index = -1, when = {}) {
    const { favorites } = entrySettings(data);
    const editing = mode === 'favorite';
    const detail = mode !== 'confirm' || !walletCategoryAllowed(data, template.categoryId);
    const title = editing ? (index < 0 ? 'お気に入りに追加' : 'お気に入りを編集') :
      detail ? '内容を変更' : quickTitle(data, template);
    const options = data.categories.filter(c => !c.hidden).map(c =>
      `<option value="${escapeWalletHtml(c.id)}" ${c.id === template.categoryId ? 'selected' : ''}>${escapeWalletHtml(c.name)}</option>`);
    const canAdd = !favorites.some(f => templateKey(f) === templateKey(template));
    view(title, `<form novalidate>
      <label class="quick-price">
        <input id="quick-amount" aria-label="金額（円）" inputmode="numeric" autocomplete="off"
          placeholder="0" value="${template.amount ? formatCurrency(template.amount) : ''}">円 ${walletIcon('pen')}
      </label>
      ${detail ? `<label>カテゴリー<select id="quick-category" class="field__input">
        <option value="">選んでください</option>${options.join('')}</select></label>
        <label>何に使いましたか？（任意）<input id="quick-memo" class="field__input"
          maxlength="${MEMO_MAX_LENGTH}" autocomplete="off"></label>` :
        `<p>カテゴリー　${escapeWalletHtml(walletCategoryName(data, template))}</p>`}
      <button id="quick-save" class="btn btn--primary" type="submit">${editing ? 'お気に入りを保存' : '記録する'}</button>
      </form>
      <div class="quick-secondary">
      ${!detail ? '<button id="quick-edit">内容を変更</button>' : ''}
      ${!editing && canAdd ? '<button id="quick-star">' + walletIcon('star') + 'お気に入りに追加</button>' : ''}
      ${editing ? '<button id="quick-back">一覧へ</button>' : ''}
      ${editing && index >= 0 ? '<button id="favorite-remove">お気に入りから削除</button>' : ''}
      </div>`);
    if (!editing) bindExpenseWhen(get('form'), when, null, template.categoryId);
    const amount = get('#quick-amount');
    bindEntryAmount(amount, true);
    const sizePrice = () => amount.style.width = Math.max(3, Math.min(7, amount.value.length)) + 'ch';
    amount.addEventListener('input', sizePrice);
    amount.addEventListener('blur', sizePrice);
    sizePrice();
    if (detail) get('#quick-memo').value = template.memo;
    get('form').oninput = event => event.currentTarget.setAttribute('data-dirty', '');
    function current() {
      return { categoryId: get('#quick-category')?.value ?? template.categoryId,
        memo: get('#quick-memo')?.value ?? template.memo, amount: amount.value };
    }
    function change(next) {
      const dirty = !!get('form[data-dirty]');
      const draft = current();
      editor({ ...draft, amount: '' }, next, -1, get('form').readWhen());
      const price = get('#quick-amount');
      price.value = draft.amount;
      price.dispatchEvent(new Event('input'));
      if (dirty) get('form').setAttribute('data-dirty', '');
    }
    get('#quick-edit')?.addEventListener('click', () => change('edit'));
    get('#quick-star')?.addEventListener('click', () => change('favorite'));
    get('#quick-back')?.addEventListener('click', () => {
      if (canDiscard()) manage();
    });
    get('#favorite-remove')?.addEventListener('click', () => {
      if (window.confirm('お気に入りから削除しますか？ 支出履歴は残ります。')) {
        update({ favorites: favorites.filter((_, i) => i !== index) });
      }
    });
    get('form').onsubmit = event => {
      event.preventDefault();
      if (!sheet.open || !event.target.isConnected || data !== appData || isSubmitting) return;
      const draft = current();
      if (editing) {
        const result = validateTransaction(draft.amount, draft.categoryId, draft.memo, AMOUNT_MAX, data);
        if (!result.ok) return error(result.error);
        const list = favorites.slice();
        list[index < 0 ? list.length : index] = entryTemplate(result);
        return update({ favorites: list });
      }
      isSubmitting = true;
      try {
        const result = recordWalletExpense(draft.amount, draft.categoryId, draft.memo, get('form').readWhen());
        if (!result.ok) return error(result.error);
        close();
        completeWalletExpense(result.tx, result.carryChanged);
      } finally {
        isSubmitting = false;
      }
    };
  }

  if (item) editor(item, favorite ? 'favorite' : 'confirm');
  else manage();
  resize();
  viewport?.addEventListener('resize', resize);
  viewport?.addEventListener('scroll', resize);
  sheet.oncancel = event => {
    if (!canDiscard()) event.preventDefault();
  };
  sheet.onclose = () => {
    viewport?.removeEventListener('resize', resize);
    viewport?.removeEventListener('scroll', resize);
    sheet.remove();
  };
  sheet.showModal();
}


function bindEntryShortcuts(form, data) {
  const input = form.querySelector('#spend-amount-input');
  bindEntryAmount(input);
  const prefs = entrySettings(data);
  if (prefs.amounts) {
    const keys = document.createElement('div');
    keys.className = 'amount-keys';
    for (const add of [100, 500, 1000, 0]) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = add ? '+' + formatCurrency(add) + '円' : 'クリア';
      button.onclick = () => {
        const old = normalizeInput(input.value);
        const next = validateAmount(String(Number(old) + add));
        if (add && (!/^\d*$/.test(old) || !next.ok)) {
          showFieldError(input.id, 'spend-amount-error', validateAmount(input.value).error || next.error);
          return;
        }
        input.value = add ? formatCurrency(next.value) : '';
        input.dispatchEvent(new Event('input', { bubbles: true }));
      };
      keys.append(button);
    }
    input.after(keys);
  }

  // Keep the original picker in its configured order. Offer separate shortcuts
  // only when a long picker would require scrolling.
  const picker = form.querySelector('.category-picker');
  if (prefs.suggestions && picker.childElementCount > 6) {
    const counts = new Map();
    const buttons = new Map([...picker.children].map(b => [b.dataset.cat, b]));
    const rows = data.transactions.filter(t => !t.deletedAt && buttons.has(t.categoryId)).sort(compareExpenseDate);
    for (const t of rows) counts.set(t.categoryId, (counts.get(t.categoryId) || 0) + 1);
    const recent = rows[0]?.categoryId;
    const choices = [...counts.keys()].sort((a,b) => counts.get(b) - counts.get(a));
    const bar = document.createElement('div');
    bar.className = 'category-shortcuts';
    for (const id of new Set([recent, ...choices.slice(0, 2)])) {
      if (!id) continue;
      const shortcut = document.createElement('button');
      shortcut.type = 'button';
      shortcut.dataset.shortcut = id;
      shortcut.setAttribute('aria-pressed', 'false');
      shortcut.textContent = buttons.get(id).textContent.trim();
      shortcut.onclick = () => buttons.get(id).click();
      bar.append(shortcut);
    }
    if (bar.childElementCount) {
      picker.addEventListener('click', () => {
        const selected = picker.querySelector('[aria-pressed="true"]')?.dataset.cat;
        for (const el of bar.children) {
          el.setAttribute('aria-pressed', String(el.dataset.shortcut === selected));
        }
      });
      bar.prepend('最近・よく使う');
      picker.before(bar);
    }
  }

  const viewport = window.visualViewport;
  function keyboardSpace() {
    const bottom = Math.max(0, innerHeight - viewport.height - viewport.offsetTop);
    form.style.setProperty('--keyboard', bottom + 'px');
  }
  if (viewport) {
    viewport.addEventListener('resize', keyboardSpace);
    viewport.addEventListener('scroll', keyboardSpace);
    const observer = new MutationObserver(() => {
      if (form.isConnected) return;
      observer.disconnect();
      viewport.removeEventListener('resize', keyboardSpace);
      viewport.removeEventListener('scroll', keyboardSpace);
    });
    observer.observe(getAppRoot(), { childList: true });
    keyboardSpace();
  }
  input.focus({ preventScroll: true });
}
