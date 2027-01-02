'use strict';

const DEFAULT_WALLET_CATEGORIES = [
  ['essential', '生活に必要'],
  ['fun', '楽しみ'],
  ['memory', '経験・思い出'],
  ['invest', '自己投資'],
];
const CATEGORY_NAME_LIMIT = 80;

function defaultWalletCategories() {
  return DEFAULT_WALLET_CATEGORIES.map(([id, name]) => ({ id, name, hidden: false }));
}

function walletCategoryName(data, tx) {
  return data.categories.find(category => category.id === tx.categoryId)?.name || 'カテゴリー未設定';
}

function escapeWalletHtml(text) {
  const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  return String(text).replace(/[&<>"']/g, character => entities[character]);
}

function migrateWalletCategories(data) {
  data.categories = defaultWalletCategories();
  const idsByName = new Map(data.categories.map(category => [category.name, category.id]));
  for (const tx of data.transactions) {
    const name = typeof tx.category === 'string' && tx.category.trim() || 'カテゴリー未設定';
    if (!idsByName.has(name)) {
      const id = 'legacy-' + data.categories.length;
      data.categories.push({ id, name, hidden: true });
      idsByName.set(name, id);
    }
    tx.categoryId = idsByName.get(name);
    delete tx.category;
  }
}

function validWalletCategories(categories) {
  if (!Array.isArray(categories)) return false;
  const ids = new Set();
  const names = new Set();
  let active = false;
  for (const category of categories) {
    if (!category || (category.reviewDays !== undefined && !isInterval(category.reviewDays)) || typeof category.id !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(category.id) ||
        typeof category.name !== 'string' || !category.name || category.name !== category.name.trim() ||
        typeof category.hidden !== 'boolean' || ids.has(category.id) || names.has(category.name)) return false;
    ids.add(category.id);
    names.add(category.name);
    active ||= !category.hidden;
  }
  return active;
}

function walletCategoryAllowed(data, id, existingId) {
  return data.categories.some(category => category.id === id && (!category.hidden || id === existingId));
}

function walletCategoryButtons(data, selectedId) {
  return data.categories.filter(category => !category.hidden || category.id === selectedId).map(category => {
    const selected = category.id === selectedId;
    return '<button type="button" class="cat-btn' + (selected ? ' cat-btn--selected' : '') +
      '" data-cat="' + escapeWalletHtml(category.id) + '" aria-pressed="' + selected + '">' +
      escapeWalletHtml(category.name) + '</button>';
  }).join('');
}

function resetWalletCategories(categories) {
  const defaults = defaultWalletCategories();
  const defaultIds = new Set(defaults.map(category => category.id));
  const custom = categories.filter(category => !defaultIds.has(category.id));
  const names = new Set([...defaults, ...custom].map(category => category.name));
  const reserved = new Set(defaults.map(category => category.name));
  return defaults.concat(custom.map(category => {
    let name = category.name;
    if (reserved.has(name)) {
      let index = 2;
      do {
        const suffix = '（' + index++ + '）';
        name = category.name.slice(0, CATEGORY_NAME_LIMIT - suffix.length) + suffix;
      } while (names.has(name));
      names.add(name);
    }
    return { ...category, name, hidden: true };
  }));
}

function changeWalletCategories(data, change) {
  const categories = data.categories.map(category => ({ ...category }));
  const index = categories.findIndex(category => category.id === change.id);
  const category = categories[index];
  if (change.action === 'reset') return { categories: resetWalletCategories(categories) };
  if (change.action === 'add' || change.action === 'rename') {
    const name = change.name.trim();
    if (!name || name.length > CATEGORY_NAME_LIMIT) return { error: '名前は1〜80文字で入力してください。' };
    if (categories.some(item => item.id !== change.id && item.name === name)) {
      return { error: '同じ名前のカテゴリーがすでにあります。' };
    }
    if (category) category.name = name;
    else categories.push({ id: 'custom-' + crypto.randomUUID(), name, hidden: false });
    if ('days' in change) {
      const target = category || categories.at(-1);
      if (isInterval(change.days)) target.reviewDays = change.days;
      else delete target.reviewDays;
    }
  } else if (category && change.action === 'restore') {
    category.hidden = false;
  } else if (category && (change.action === 'hide' || change.action === 'delete')) {
    if (!category.hidden && categories.filter(item => !item.hidden).length === 1) {
      return { error: '表示するカテゴリーを1つ以上残してください。' };
    }
    const referenced = data.transactions.some(tx => tx.categoryId === category.id);
    if (change.action === 'delete' && !referenced) categories.splice(index, 1);
    else category.hidden = true;
  } else if (category && !category.hidden && ['up', 'down'].includes(change.action)) {
    const step = change.action === 'up' ? -1 : 1;
    let adjacent = index + step;
    while (categories[adjacent]?.hidden) adjacent += step;
    if (categories[adjacent]) [categories[index], categories[adjacent]] = [categories[adjacent], category];
  }
  return { categories };
}

function bindWalletCategorySettings() {
  const panel = document.getElementById('wallet-category-settings');
  if (!panel) return;
  const list = panel.querySelector('#wallet-category-list');
  const status = panel.querySelector('#wallet-category-status');
  const newName = panel.querySelector('#wallet-category-name');

  function render() {
    const categories = appData?.categories || defaultWalletCategories();
    const visible = categories.filter(category => !category.hidden);
    panel.querySelector("#wallet-category-title span").textContent = visible.length + "種類";
    const hidden = categories.filter(category => category.hidden);
    const button = (action, label, disabled = false) =>
      '<button class="btn btn--outline" type="' + (action === 'rename' ? 'submit' : 'button') +
      '" data-category-action="' + action + '"' + (disabled ? ' disabled' : '') + '>' + label + '</button>';
    list.innerHTML = [...visible, ...hidden].map((category, index) => `
      <li>
        <form class="wallet-category-row" data-category-id="${escapeWalletHtml(category.id)}" novalidate>
          <label class="sr-only" for="category-name-${escapeWalletHtml(category.id)}">${escapeWalletHtml(category.name)}の名前</label>
          <div class="wallet-category-name">
            <input type="text" class="field__input" id="category-name-${escapeWalletHtml(category.id)}"
              maxlength="${Math.max(CATEGORY_NAME_LIMIT, category.name.length)}" value="${escapeWalletHtml(category.name)}">
            ${button('rename', '保存')}
          </div>
          ${intervalPicker(category.reviewDays,"全体設定に従う")}
          <div class="settings-actions">
            ${category.hidden ? button('restore', '再表示') : [
              button('up', '上へ', index === 0), button('down', '下へ', index === visible.length - 1),
              button('hide', '非表示'),
            ].join('')}
            ${button('delete', '削除')}
          </div>
          ${category.hidden ? '<p>非表示</p>' : ''}
        </form>
      </li>`).join('');
  }

  function apply(change, source) {
    if (!source.isConnected) return;
    // 並べ替えや他の行の保存で、入力中のカテゴリー名を消さない。
    const drafts = [...list.querySelectorAll('input,select')].filter(input =>
      (input.matches('select') ? input.hasAttribute('data-interval-edited') : input.value !== input.defaultValue) &&
      !(change.action === 'rename' && input.form.dataset.categoryId === change.id));
    const dropsDraft = drafts.some(input => change.action === 'reset' ||
      (change.action === 'delete' && input.form.dataset.categoryId === change.id));
    if (dropsDraft && !window.confirm('保存していないカテゴリー名を破棄しますか？')) return;
    const data = appData || createDefaultData();
    const result = changeWalletCategories(data, change);
    if (result.error) { status.textContent = result.error; return; }
    const candidate = { ...data, categories: result.categories };
    const saved = saveData(candidate);
    if (!saved.ok) { status.textContent = saved.error; return; }
    appData = candidate;
    if (change.action === 'add') {
      newName.value = '';
      newName.form.querySelector('select').value = '';
      newName.form.querySelector('select').removeAttribute('data-interval-edited');
    }
    status.textContent = change.action === 'delete' && appData.categories.some(category => category.id === change.id)
      ? '使用履歴があるため非表示にしました。' : 'カテゴリー設定を保存しました。';
    render();
    if (change.action !== 'reset') {
      for (const input of drafts) {
        const field = input.id ? document.getElementById(input.id) :
          [...list.querySelectorAll('select')].find(f=>f.form.dataset.categoryId===input.form.dataset.categoryId);
        if (field) {
          field.value = input.value;
          if (field.matches('select')) field.setAttribute('data-interval-edited','');
        }
      }
    }
    if (change.id) {
      const row = [...list.querySelectorAll('.wallet-category-row')].find(form => form.dataset.categoryId === change.id);
      const button = row?.querySelector('[data-category-action="' + change.action + '"]:not(:disabled)');
      (button || row?.querySelector('input') || newName).focus();
    }
  }

  panel.addEventListener('change', event=>{
    if (event.target.matches('select')) event.target.setAttribute('data-interval-edited','');
  });
  panel.addEventListener('submit', event => {
    event.preventDefault();
    const form = event.target;
    const interval = form.querySelector('select').value;
    const days = interval === '' ? null : Number(interval);
    if (form.id === 'wallet-category-add') apply({ action: 'add', days, name: newName.value }, form);
    else apply({ action: 'rename', days, id: form.dataset.categoryId, name: form.querySelector('input').value }, form);
  });
  panel.addEventListener('click', event => {
    const button = event.target.closest('button[data-category-action]');
    if (!button || button.type === 'submit') return;
    const action = button.dataset.categoryAction;
    if (action === 'reset' && !window.confirm('初期カテゴリーを表示し、カスタムカテゴリーを非表示にしますか？ 支出履歴は保持されます。')) return;
    apply({ action, id: button.form?.dataset.categoryId }, button);
  });
  render();
}
