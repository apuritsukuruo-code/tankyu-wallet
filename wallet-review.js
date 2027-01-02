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
  const now = new Date();
  const source = getSatisfactionObj(tx).status !== 'pending' ? 'correction' :
    tx.localDate === dayBefore(now) ? 'next-day' : 'later';
  const changed = { ...tx, satisfaction: makeReviewAnswer(choice, now, source) };
  const transactions = data.transactions.map(item => item === tx ? changed : item);
  const result = save({ ...data, transactions });
  if (result.ok) data.transactions = transactions;
  return result;
}

function expenseSortKey(tx) {
  return [tx.localDate, expenseTime(tx) || '--:--', tx.createdAt || '', tx.id].join('|');
}

function compareExpenseDate(a, b) {
  const first = expenseSortKey(a), second = expenseSortKey(b);
  return first === second ? 0 : first < second ? 1 : -1;
}

function recordedStamp(tx) {
  if (typeof tx.createdAt !== 'string' || !tx.createdAt.includes('T')) return '';
  const date = new Date(tx.createdAt);
  const offset = Number.isInteger(tx.timezoneOffsetMinutes) ? tx.timezoneOffsetMinutes : date.getTimezoneOffset();
  const local = new Date(+date - offset * 60000);
  return Number.isFinite(+local) ? local.toISOString().slice(0,19).replace('T', ' ') : '';
}

function reviewTime(tx) {
  if ('spentTime' in tx) {
    if (validExpenseTime(tx.spentTime)) return { label: '支出時刻', time: tx.spentTime };
    const recorded = recordedStamp(tx);
    return recorded && recorded.slice(0,10) === tx.localDate ? { label: '記録時刻', time: recorded.slice(11) } : null;
  }
  // Legacy entries often copied the recording time to occurredAt.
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

function reviewMemoSuggestions(data, category, query = '') {
  const filter = query.normalize('NFKC').toLowerCase();
  const entries = new Map();
  for (const tx of data.transactions) {
    if (tx.deletedAt != null || !tx.memo?.trim() || /[\r\n]/.test(tx.memo)) continue;
    if (filter && (!tx.memo.normalize('NFKC').toLowerCase().includes(filter) || tx.memo === query)) continue;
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
  // Repeat uses can outrank a more recent one-off, with a capped two-week boost.
  const rank = entry => entry.last + Math.min(14, (entry.frequency - 1) * 3) * 86400000;
  return [...entries.values()].sort((a, b) => b.same - a.same || rank(b) - rank(a) || b.last - a.last)
    .slice(0, 4).map(entry => entry.memo);
}

function bindMemoSuggestions(form, data, category) {
  if (!entrySettings(data).suggestions) return;
  const input = form.querySelector('#spend-memo-input');
  const list = form.querySelector('#memo-suggestions');
  const clear = () => { list.hidden = true; list.replaceChildren(); };
  function refresh() {
    clear();
    if (document.activeElement !== input) return;
    const query = input.value;
    for (const memo of reviewMemoSuggestions(data, category(), query)) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = memo;
      button.addEventListener('pointerdown', e => e.preventDefault());
      button.onclick = () => {
        if (input.value !== query || !button.isConnected) return;
        input.value = memo;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.focus();
        clear();
      };
      list.append(button);
    }
    list.hidden = !list.childElementCount;
  }
  input.addEventListener('focus', refresh);
  input.addEventListener('input', refresh);
  list.parentElement.addEventListener('focusout', e => {
    // Let a tap on the submit button complete before collapsing the list.
    if (!list.parentElement.contains(e.relatedTarget)) setTimeout(() => {
      if (!list.parentElement.contains(document.activeElement)) clear();
    }, 150);
  });
}

// A session contains only IDs from the first screen. Deferral never writes to disk.
let reviewSession = null;

function newReviewSession(pending) {
  return { ids: pending.map(tx => tx.id), index: 0, answered: 0, deferred: 0, periodId: pending[0]?.periodId };
}

function reviewIdentity(tx, now, data) {
  const category = escapeWalletHtml(walletCategoryName(data, tx));
  const stamp = reviewTime(tx);
  const memo = tx.memo?.trim() ? escapeWalletHtml(tx.memo) : '';
  return `<div class="review-identity">
    <p class="review-when">${reviewDate(tx, now)}${stamp ? `<span>${stamp.label} ${stamp.time.slice(0, 5)}</span>` : ''}</p>
    ${photoButton(tx)}
    <h2 tabindex="-1" id="review-card-memo" dir="auto">${memo || category}</h2>
    <p class="review-price">${formatCurrency(tx.amount)}<span>円</span></p>
    ${memo ? `<p class="review-category">${category}</p>` : ''}
  </div>`;
}

function reviewButtons(tx, edit = false) {
  const current = decisionState(tx);
  const id = escapeWalletHtml(tx.id);
  return `<div class="review-card__answers" role="group" aria-labelledby="review-card-q">
    ${decisionChoices.map(([value, label]) => `
      <button type="button" class="review-ans-btn review-ans-btn--${value}"
        data-review-action="answer" data-value="${value}" data-tx-id="${id}"
        ${edit ? `aria-pressed="${current === value}"` : ''}>${label}</button>`).join('')}
    ${edit ? '' : `<button type="button" class="review-ans-btn review-ans-btn--later"
      data-review-action="later" data-tx-id="${id}">あとで回答する</button>`}
  </div>`;
}

function buildReviewCardHtml(tx, count, now, data, position = 1) {
  return `<section class="review-card" id="review-card">
    <div class="review-progress">
      <span>${tx.decision?.value==='unsure' ? 'もう一度振り返る' : '未回答の振り返り'}</span>
      ${count > 1 ? `<span aria-label="${count}件中${position}件目">${position} / ${count}</span>` : ''}
    </div>
    ${reviewIdentity(tx, now, data)}
    <p class="review-card__question" id="review-card-q">${decisionQuestion}</p>
    ${reviewButtons(tx)}
  </section>`;
}

function reviewEndHtml(session) {
  const { answered, deferred, ids } = session;
  const title = !ids.length ? '今は振り返る支出がありません' :
    deferred || session.limited ? '今回の振り返りはここまでです' : '振り返りが完了しました';
  return `<section class="review-end" aria-live="polite">
    <h1 tabindex="-1">${title}</h1>
    ${ids.length ? `<p>回答 ${answered}件${deferred ? '　保留 ' + deferred + '件' : ''}</p>` : ''}
    ${session.limited ? '<p>残りは「振り返り」から再開できます。</p>' : deferred ? '<p>保留した支出は「振り返り」から再開できます。</p>' : ''}
    <button type="button" class="btn btn--primary" id="review-results">振り返り結果を見る</button>
    <button type="button" class="btn btn--outline" id="review-return">ホームに戻る</button>
  </section>`;
}

function showPendingReview(advance = false) {
  activeMonth = getLocalYearMonth();
  const now = new Date();
  if (!advance || !reviewSession) reviewSession = newReviewSession(getPendingReviews(appData, now));
  const session = reviewSession;
  const tx = session.index < session.ids.length ? findTransaction(appData.transactions, session.ids[session.index]) : null;
  renderScreen(`<div class="page pending-page" role="main">
    <header class="app-header">
      <button class="btn-back" id="pending-review-back" type="button">← ホームへ</button>
      ${session.ids.length > 3 && !session.index ? '<button type="button" id="recent-three">最近の3件を振り返る</button>' : ''}
    </header>
    <div class="container">
      ${session.last ? '<button class="previous-response" type="button">直前の回答に満足度・理由を追加</button>' : ''}
      ${tx ? buildReviewCardHtml(tx, session.ids.length, now, appData, session.index + 1) : reviewEndHtml(session)}
    </div>
  </div>`);
  const previous = document.querySelector('.previous-response');
  if (previous) previous.onclick = () => openDecisionEditor(findTransaction(appData.transactions,session.last), () => {
    previous.textContent = '直前の回答を編集';
  });
  const exit = () => {
    reviewSession = null;
    clearPendingReviewRoute();
    showHomeScreen();
  };
  document.getElementById('pending-review-back').onclick = exit;
  document.getElementById('recent-three')?.addEventListener('click', () => {
    const latest = getPendingReviews(appData, new Date()).sort(compareExpenseDate).slice(0, 3);
    reviewSession = { ...newReviewSession(latest), limited: true };
    showPendingReview(true);
  });
  if (tx) {
    const card = document.getElementById('review-card');
    card.addEventListener('click', handleHomeClick);
    if (advance) {
      card.classList.add('review-next');
      // Block taps landing on the next expense during the transition, even with motion off.
      const buttons = card.querySelectorAll('button');
      buttons.forEach(button => button.disabled = true);
      setTimeout(() => buttons.forEach(button => button.disabled = false), 230);
    }
  } else {
    document.getElementById('review-return').onclick = exit;
    document.getElementById('review-results').onclick = () => {
      reviewSession = null;
      clearPendingReviewRoute();
      showReviewScreen(session.periodId);
    };
  }
  document.querySelector('.pending-page [tabindex="-1"]').focus({ preventScroll: true });
  window.scrollTo(0, 0);
}

function askRetry(save) {
  const dialog = document.createElement('dialog');
  dialog.className = 'wallet-funds-dialog modal';
  dialog.setAttribute('aria-label','再評価の予定');
  dialog.innerHTML = `<h2>いつ、もう一度振り返りますか？</h2>${retryPicker()}
    <p role="alert" class="field__error"></p><div class="btn-group">
    <button class="btn btn--outline">キャンセル</button><button class="btn btn--primary">決定</button></div>`;
  document.body.append(dialog);
  const read = bindRetry(dialog);
  dialog.querySelector('.retry-choice').hidden=false;
  dialog.querySelector('.btn--outline').onclick=()=>dialog.close();
  dialog.querySelector('.btn--primary').onclick=()=>{
    if (!dialog.open) return;
    const next=read();
    if(next===false) {
      dialog.querySelector('[role=alert]').textContent='再評価の予定を選んでください。';
      return;
    }
    dialog.close();
    save(next);
  };
  dialog.onclose=()=>dialog.remove();
  dialog.showModal();
}

function handleReviewAction(button) {
  if (button.disabled || !button.isConnected || !confirmWalletDiscard()) return;
  const { txId, value, reviewAction } = button.dataset;
  const inline = !!button.closest('.home-page');
  const session = inline ? newReviewSession(getPendingReviews(appData, new Date())
    .filter(tx => !sessionSkipped.has(tx.id))) : reviewSession;
  if (!session || session.ids[session.index] !== txId) return;
  function advance(next) {
    if (!button.isConnected) return;
    if (reviewAction === 'later') {
      sessionSkipped.add(txId);
      session.deferred++;
      session.last = null;
    } else {
      const tx = findTransaction(appData.transactions,txId);
      const result = saveDecision(appData,txId,{value,next,source:tx.decision ? 'retry' : 'review'});
      if (!result.ok) return showWalletError('回答を保存できませんでした。' + result.error);
      session.last = txId;
      session.answered++;
    }
    clearUndoState();
    if (inline && !demoMode) history.replaceState(history.state, '', reviewRoute);
    reviewSession = session;
    session.index++;
    showPendingReview(true);
  }
  if (value === 'unsure') askRetry(advance);
  else advance(null);
}

// The collapsible response lists double as editable review history.
function ratedSpending(data, expenses, value, label, total) {
  const forgotten = value === 'forgotten';
  const list = expenses.filter(tx => {
    const answer = getSatisfactionObj(tx);
    return forgotten ? decisionState(tx) === 'forgotten' : answer.status === 'answered' && answer.value === value;
  });
  if (!list.length) return '';
  const rows = decisionRows(data,list);
  return `<details class="rated-list${forgotten ? ' forgotten-list' : ''}">
    <summary>${label}<span>${list.length}件${forgotten ? '　' + formatCurrency(total.forgottenAmount) + '円' : ''}</span></summary>
    ${forgotten ? `<p class="forgotten-share">回答済み${total.answered}件のうち${total.forgottenPercent}%</p>` : ''}
    <ul>${rows}</ul></details>`;
}

function decisionRows(data,list) {
  return list.map(tx => {
    const stamp = reviewTime(tx);
    const date = tx.localDate.slice(5).replace('-', '/') + (stamp ? ' ' + stamp.label + ' ' + stamp.time.slice(0, 5) : '');
    const category = escapeWalletHtml(walletCategoryName(data, tx));
    const memo = tx.memo?.trim();
    return `<li>
      <div><b dir="auto">${memo ? escapeWalletHtml(tx.memo) : category}</b>
        <small>${escapeWalletHtml(date)}${memo ? '　' + category : ''}</small>
        ${tx.decision?.value==='unsure' ? '<small>' + (tx.decision.next ? '再評価 ' + expenseDayLabel(tx.decision.next) : '再通知なし') + '</small>' : ''}
      </div>
      <div><strong>${formatCurrency(tx.amount)}円</strong>
        <button type="button" class="edit-rating" data-tx-id="${escapeWalletHtml(tx.id)}">${tx.decision ? "回答を編集" : "回答を追加・変更"}</button>
      </div>
    </li>`;
  }).join('');
}

function openDecisionEditor(tx, done) {
  if (!tx || document.querySelector('.review-editor[open]')) return;
  let value = decisionState(tx);
  let rating = tx.satisfaction.value ?? null;
  const dialog = document.createElement('dialog');
  dialog.className = 'wallet-funds-dialog modal review-editor';
  dialog.setAttribute('aria-label','振り返りを編集');
  dialog.innerHTML = `<h2>振り返りを編集</h2>
    ${reviewIdentity(tx,new Date(),appData).replace('id="review-card-memo"','class="edit-purchase"')}
    <p id="editor-q">${decisionQuestion}</p>
    ${reviewButtons(tx,true).replace('aria-labelledby="review-card-q"','aria-labelledby="editor-q"')}
    ${retryPicker(tx.decision?.next)}
    <section class="optional-score">
      <p>この支出に満足していますか？（任意）</p>
      <div class="review-card__answers">
      ${reviewChoices.slice(0,3).map(([n,label])=>`<button class="review-ans-btn" data-score="${n}" aria-pressed="${rating===n}">${label}</button>`).join('')}
      </div>
    </section>
    <details class="review-reasons" ${tx.decision?.note || tx.decision?.reasons.length?'open':''}>
      <summary>理由・未来の自分へのメモ（任意）</summary>
      ${reasons.map((r,i)=>`<label><input type="checkbox" value="${i}" ${tx.decision?.reasons.includes(r)?'checked':''}>${r}</label>`).join('')}
      <label>未来の自分にメモを残す<textarea class="field__input" rows="3" maxlength="300"
        placeholder="例　家に似たものがあったので、次は確認してから買う"></textarea></label>
    </details>
    <p role="alert" class="field__error"></p>
    <div class="btn-group"><button class="btn btn--outline" id="rating-cancel">キャンセル</button>
      <button class="btn btn--primary" id="rating-save">変更を保存</button></div>`;
  document.body.append(dialog);
  bindPhotoViews(dialog);
  const get = s=>dialog.querySelector(s);
  get('textarea').value=tx.decision?.note || '';
  const read = bindRetry(dialog);
  function render() {
    for (const b of dialog.querySelectorAll('[data-value]')) b.setAttribute('aria-pressed',String(b.dataset.value===value));
    for (const b of dialog.querySelectorAll('[data-score]')) b.setAttribute('aria-pressed',String(+b.dataset.score===rating));
    get('.retry-choice').hidden = value!=='unsure';
    get('.optional-score').hidden = value==='forgotten' && !tx.satisfaction.value;
  }
  for (const b of dialog.querySelectorAll('[data-value]')) b.onclick=()=>{
    value=b.dataset.value;
    if(value==='forgotten' && !tx.satisfaction.value) rating=null;
    render();
  };
  for (const b of dialog.querySelectorAll('[data-score]')) b.onclick=()=>{
    rating=rating===+b.dataset.score ? null : +b.dataset.score;
    render();
  };
  render();
  get('#rating-cancel').onclick=()=>dialog.close();
  dialog.onclose=()=>dialog.remove();
  get('#rating-save').onclick=()=>{
    if (!dialog.open) return;
    const items=[...dialog.querySelectorAll('input:checked')].map(el=>reasons[+el.value]);
    const note=get('textarea').value;
    const fail=msg=>{ get('[role=alert]').textContent=msg; };
    if (value==='legacy' && (items.length || note || !rating)) return fail('購入判断を選ぶと、理由やメモも保存できます。');
    const result = value==='legacy' ? saveReview(appData,tx.id,rating) :
      saveDecision(appData,tx.id,{value, rating, next:value==='unsure'?read():null, reasons:items,note,source:'correction'});
    if (!result.ok) return fail(result.error);
    dialog.close();
    done();
  };
  dialog.showModal();
}

function bindReviewHistory(periodId) {
  const summary = document.querySelector('.review-summary');
  summary.addEventListener('click', event => {
    const tab=event.target.closest('[data-wallet-choice]');
    if(tab) {
      for(const b of summary.querySelectorAll('[data-wallet-choice]')) b.setAttribute('aria-pressed',String(b===tab));
      const rows=appData.transactions.filter(t=>!t.deletedAt && t.periodId===periodId).sort(compareExpenseDate);
      summary.querySelector('.past-wallet').innerHTML=decisionWallet(appData,rows,aggregateReview(appData,periodId).total,tab.dataset.walletChoice);
      return;
    }
    const source=event.target.closest('.edit-rating');
    if (!source) return;
    const tx=findTransaction(appData.transactions,source.dataset.txId);
    if (!tx || tx.deletedAt || tx.periodId!==periodId) return;
    openDecisionEditor(tx,()=>{
      showReviewScreen(periodId);
      const state=decisionState(findTransaction(appData.transactions,tx.id));
      const tab=document.querySelector(`[data-wallet-choice="${state}"]`);
      if (tab?.getAttribute('aria-pressed')==='false') tab.click();
      const row=[...document.querySelectorAll('.rated-list .edit-rating')].find(el=>el.dataset.txId===tx.id);
      if (row) {
        for (let parent=row.closest('details'); parent; parent=parent.parentElement.closest('details')) parent.open=true;
        row.focus();
        row.scrollIntoView({block:'center'});
      }
    });
  });
}
