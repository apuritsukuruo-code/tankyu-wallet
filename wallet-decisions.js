'use strict';

// 0 is an explicit opt-out. Absent settings and legacy expenses keep their
// original next-day schedule. Only a brand new wallet defaults to three days.
const reviewIntervals = [1,3,5,7,14,30,0];
const decisionChoices = [
  ['same','同じ選択をする'], ['other','別の選択をする'], ['skip','支払わない'],
  ['unsure','まだ判断できない'], ['forgotten','覚えていない'],
];
const decisionNames = Object.fromEntries([...decisionChoices,
  ['pending','未回答'],['excluded','振り返り対象外'],['legacy','購入判断は未取得']]);
const reasons = ['値段以上の価値があった','必要な買い物だった','楽しい思い出になった','今も使っている',
  '自分の役に立った','もっと安いもので十分だった','思ったより使わなかった','必要なかった',
  '衝動買いだった','他のことに使いたい','別の商品にすればよかった','その他'];
const decisionQuestion = '今、支払う前に戻れるとしたら？';
const isInterval = n => reviewIntervals.includes(n);
const intervalLabel = n => n === 0 ? '振り返り対象外' : n === 1 ? '翌日' : n + '日後';
function reviewInterval(data, id, override) {
  const category = data.categories.find(c => c.id === id);
  return [override,category?.reviewDays,data.settings.reviewDays].find(isInterval) ?? 1;
}
function calendarPlus(day, n) {
  const [y,m,d] = day.split('-').map(Number);
  return expenseDay(new Date(y,m-1,d+n,12));
}
function initialDue(tx) {
  if (tx.reviewDays === 0) return null;
  return tx.firstDue || calendarPlus(tx.localDate, tx.reviewDays ?? 1);
}

function decisionState(tx) {
  if (tx.reviewDays === 0) return 'excluded';
  if (tx.decision) return tx.decision.value;
  const sat = getSatisfactionObj(tx);
  return sat.status === 'pending' ? 'pending' : sat.status === 'forgotten' ? 'forgotten' : 'legacy';
}
function scheduledReview(tx) {
  const state = decisionState(tx);
  if (state === 'unsure') return tx.decision.next || null;
  return state === 'pending' ? initialDue(tx) : null;
}
function reviewStatusText(tx) {
  const state = decisionState(tx);
  const due = scheduledReview(tx);
  if (due && !expenseReady(tx,new Date())) return (state === 'unsure' ? '再評価 ' : '振り返り ') + due.replaceAll('-','/');
  return state === 'legacy' ? '回答済み' : decisionNames[state];
}
function recheckDate(choice,custom,now) {
  const today = expenseDay(now);
  if (choice === 'none') return null;
  const result = choice === 'custom' ? custom :
    ['3','7','14','30'].includes(choice) ? calendarPlus(today,Number(choice)) : '';
  return validExpenseDay(result) && result > today && result <= calendarPlus(today,89) ? result : false;
}
function validDecision(tx) {
  if (tx.reviewDays !== undefined && (!isInterval(tx.reviewDays) ||
      tx.firstDue !== (tx.reviewDays ? calendarPlus(tx.localDate,tx.reviewDays) : null))) return false;
  const d = tx.decision;
  if (d === undefined) return true;
  const validEvent = item => item && decisionChoices.some(([key])=>item.value === key) &&
    Number.isFinite(Date.parse(item.at)) && validExpenseDay(item.day) &&
    (item.next === null || (item.value === 'unsure' && validExpenseDay(item.next) && item.next > item.day));
  return validEvent(d) && Array.isArray(d.history) && d.history.length > 0 &&
    d.history.every(validEvent) && d.history.at(-1).value === d.value &&
    d.history.at(-1).next === d.next && Number.isInteger(d.postponements) && d.postponements >= 0 &&
    typeof d.note === 'string' && d.note.length <= 300 && Array.isArray(d.reasons) &&
    d.reasons.every(r=>reasons.includes(r));
}

// Return a new row, leaving the original and its first decision untouched.
// Satisfaction is never inferred from the decision, or the reverse.
function withDecision(tx, input, now) {
  const { value, next = null, source = 'review' } = input;
  if (!decisionChoices.some(([key])=>key === value) || tx.reviewDays === 0 ||
      (next !== null && (value !== 'unsure' || recheckDate('custom',next,now) === false))) return null;
  const old = tx.decision;
  const at = now.toISOString();
  const event = { value, next, at, day: expenseDay(now), source,
    spent: tx.localDate, interval: tx.reviewDays ?? 1, due: initialDue(tx),
    memoPresent: !!tx.memo?.trim(), photoPresent: !!tx.photoId };
  const changed = !old || old.value !== value || old.next !== next || source === 'retry';
  const decision = changed ? { ...event, history:[...(old?.history || []),event],
    postponements:(old?.postponements || 0) + (next ? 1 : 0) } : { ...old };
  decision.reasons = input.reasons ?? old?.reasons ?? [];
  decision.note = input.note ?? old?.note ?? '';
  const row = { ...tx, decision };
  if (input.rating != null && [1,2,3].includes(input.rating)) {
    if (tx.satisfaction.value !== input.rating) row.satisfaction = makeReviewAnswer(input.rating, now, source);
  } else if (input.rating === null || tx.satisfaction.status !== 'answered') {
    if (value === 'forgotten') {
      if (tx.satisfaction.status !== 'forgotten') row.satisfaction = makeReviewAnswer('forgotten',now,source);
    } else row.satisfaction = { status:'pending',value:null,answeredAt:null,needsReview:false };
  }
  if (changed) row.reviewFrom = at;
  return validDecision(row) ? row : null;
}

function saveDecision(data,id,input,now = new Date(),persist = saveData) {
  const original = findTransaction(data.transactions,id);
  const tx = original && !original.deletedAt && withDecision(original,input,now);
  if (!tx) return {ok:false,error:'回答と再評価日を確認してください。'};
  const transactions = data.transactions.map(t=>t === original ? tx : t);
  const result = persist({...data,transactions});
  if (result.ok) data.transactions = transactions;
  return result;
}

