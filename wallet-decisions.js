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
  if (!validExpenseDay(tx.localDate)) return false;
  if (tx.reviewDays === undefined && tx.firstDue !== undefined) return false;
  if (tx.reviewDays !== undefined && (!isInterval(tx.reviewDays) ||
      tx.firstDue !== (tx.reviewDays ? calendarPlus(tx.localDate,tx.reviewDays) : null))) return false;
  const d = tx.decision;
  if (d === undefined) return true;
  if (tx.reviewDays === 0) return false;
  const validEvent = item => item && decisionChoices.some(([key])=>item.value === key) &&
    typeof item.at === 'string' && Number.isFinite(Date.parse(item.at)) && validExpenseDay(item.day) &&
    validExpenseDay(item.spent) && isInterval(item.interval) && item.interval > 0 &&
    item.due === calendarPlus(item.spent,item.interval) &&
    typeof item.memoPresent === 'boolean' && typeof item.photoPresent === 'boolean' &&
    (item.next === null || (item.value === 'unsure' && validExpenseDay(item.next) && item.next > item.day));
  return validEvent(d) && Array.isArray(d.history) && d.history.length > 0 &&
    d.history.every(validEvent) && d.history.at(-1).value === d.value &&
    d.history.at(-1).next === d.next && d.history.at(-1).at === d.at &&
    d.postponements === d.history.filter(event=>event.next).length &&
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
  decision.updatedAt = at;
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


function intervalPicker(value, inherit = '') {
  return `<label class="interval-setting">振り返りのタイミング
    <select class="field__input review-interval">
    ${inherit ? `<option value="">${inherit}</option>` : ''}
    ${reviewIntervals.map(n=>`<option value="${n}" ${n===value?'selected':''}>${intervalLabel(n)}</option>`).join('')}
    </select></label>`;
}

function retryPicker(next) {
  const today = expenseDay();
  return `<div class="retry-choice" hidden>
    <label>再評価する日<select class="field__input retry-days">
      <option value="">選んでください</option>
      ${[3,7,14,30].map(n=>`<option value="${n}">今日から${n}日後</option>`).join('')}
      <option value="custom" ${next?'selected':''}>日付を指定</option>
      <option value="none" ${next===null?'selected':''}>再通知しない</option>
    </select></label>
    <input type="date" class="field__input retry-custom" aria-label="再評価日" ${next?'':'hidden'}
      value="${validExpenseDay(next)?next:''}" min="${calendarPlus(today,1)}" max="${calendarPlus(today,89)}">
    <p class="retry-caption" aria-live="polite"></p>
  </div>`;
}

function bindRetry(parent) {
  const box = parent.querySelector('.retry-choice');
  const field = box.querySelector('.retry-days'), custom = box.querySelector('.retry-custom');
  const read = () => recheckDate(field.value,custom.value,new Date());
  const render = () => {
    custom.hidden = field.value !== 'custom';
    box.querySelector('.retry-caption').textContent = read() ? expenseDayLabel(read()) + 'から再評価' :
      read() === null ? '履歴からいつでも回答できます。' : '明日から89日先まで選べます。';
  };
  field.onchange = custom.onchange = render;
  render();
  return read;
}

function timingSettings() {
  const days = appData.settings.reviewDays ?? 1;
  return `<details class="settings-fold" id="review-preferences">
    <summary>${walletIcon('calendar')}振り返りのタイミング<span>${intervalLabel(days)}</span></summary>
    <div class="settings-section">
      ${intervalPicker(days)}
      <p>新しい支出に適用されます。登録済みの予定は変わりません。カテゴリーごとにも変更できます。</p>
    </div></details>`;
}

function bindTimingSettings() {
  const panel=document.getElementById('review-preferences');
  const field=panel.querySelector('select');
  field.onchange=()=>{
    const reviewDays=Number(field.value);
    const settings={...appData.settings,reviewDays};
    const result=saveData({...appData,settings});
    if (!result.ok) {
      field.value=appData.settings.reviewDays ?? 1;
      return showWalletError(result.error);
    }
    appData.settings=settings;
    panel.querySelector('summary span').textContent=intervalLabel(reviewDays);
  };
}


const definite = ['same','other','skip'];
function decisionCounts() {
  return Object.fromEntries(Object.keys(decisionNames).map(key=>[key,{count:0,amount:0}]));
}

function decisionAnalysis(rows) {
  const pairs = {};
  for (const score of [3,2,1]) for (const key of definite) pairs[score+key]={count:0,amount:0,rows:[]};
  const byDay=new Map();
  let paired=0;
  for (const tx of rows) {
    if (tx.deletedAt) continue;
    const state=decisionState(tx);
    const score = tx.satisfaction.status==='answered' ? tx.satisfaction.value : null;
    if (score && definite.includes(state)) {
      const cell=pairs[score+state];
      cell.count++;
      cell.amount+=tx.amount;
      cell.rows.push(tx);
      paired++;
    }
    // The legacy answer timestamp may be a correction without a known
    // local calendar day. Never estimate a first response from that.
    const first=tx.decision?.history[0];
    if (!first || !validExpenseDay(first.spent)) continue;
    const elapsed=(Date.parse(first.day+'T00:00Z')-Date.parse(first.spent+'T00:00Z'))/86400000;
    if (!Number.isInteger(elapsed) || elapsed<0) continue;
    const key=Math.min(14,elapsed);
    if (!byDay.has(key)) byDay.set(key,{count:0,same:0,skip:0,other:0,forgotten:0,unsure:0,
      scores:[0,0,0,0],memos:0,photos:0,intervals:new Map()});
    const group=byDay.get(key);
    group.count++;
    group[first.value]++;
    if (score) group.scores[score]++;
    if(first.memoPresent) group.memos++;
    if(first.photoPresent) group.photos++;
    group.intervals.set(first.interval,(group.intervals.get(first.interval)||0)+1);
  }
  return {paired,pairs,byDay};
}

function decisionList(data,title,rows,amount) {
  const counts=`<span>${rows.length}件　${formatCurrency(amount)}円</span>`;
  if (!rows.length) return `<p class="pair-empty">${title} ${counts}</p>`;
  return `<details class="rated-list"><summary>${title} ${counts}</summary>
    <ul>${decisionRows(data,rows)}</ul></details>`;
}

function detailAnalysis(data,rows,month) {
  const {paired,pairs,byDay}=decisionAnalysis(rows);
  const pair = (score,key,title)=>{
    const cell=pairs[score+key];
    return decisionList(data,title,cell.rows,cell.amount);
  };
  const combinations = [3,2,1].map(score=>`<h4>${reviewChoices[3-score][1]}</h4>${definite.map(key =>
    pair(score,key,decisionNames[key])).join('')}`).join('');
  const dates=[...byDay].sort(([a],[b])=>a-b).map(([days,g])=>`
    <details class="day-breakdown"><summary>${days===14?'14日後以降':days===1?'翌日':days+'日後'}<span>${g.count}件</span></summary>
      <p>設定日数　${[...g.intervals].map(([n,count])=>intervalLabel(n)+' '+count+'件').join('、')}</p>
      <p>同じ選択 ${g.same}件・別の選択 ${g.other}件・支払わない ${g.skip}件</p>
      <p>覚えていない ${g.forgotten}件（${reviewPercent(g.forgotten,g.count)}%）</p>
      <p>まだ判断できない ${g.unsure}件（${reviewPercent(g.unsure,g.count)}%）</p>
      <p>現在の満足度　満足 ${g.scores[3]}件・中立 ${g.scores[2]}件・不満 ${g.scores[1]}件</p>
      <p>購入内容あり ${g.memos}件・写真あり ${g.photos}件</p>
    </details>`).join('');
  return `<section class="decision-analysis">
    <h3>満足度と購入判断</h3>
    <p class="review-note">${month}の支出で、両方を評価した${paired}件</p>
    ${paired ? pair(3,'skip','満足したけれど、今なら支払わない') +
      pair(1,'same','満足しなかったけれど、同じ選択をする') +
      `<details><summary>9通りの組み合わせを見る</summary>${combinations}</details>` :
      '<p class="no-ratings">評価データがありません。</p>'}
    <details id="elapsed-analysis"><summary>初回回答までの日数別に見る</summary>
      <p class="review-note">${month}の支出日から、初めて購入判断を回答した日までの実日数です。初回の記録がある支出だけを集計します。</p>
      ${dates||'<p>評価データがありません。</p>'}
    </details></section>`;
}

function decisionWallet(data,rows,bucket,key) {
  const {count,amount}=bucket.decisions[key];
  const list=rows.filter(t=>decisionState(t)===key);
  return `${walletFaceHtml(amount,decomposeYen(amount),'「'+decisionNames[key]+'」と回答した支出合計')}
    ${count ? decisionList(data,'対象の支出',list,amount) : '<p class="review-note">該当する支出はありません。</p>'}`;
}

function decisionSummary(data,rows,bucket,month) {
  const n = definite.reduce((sum,k)=>sum+bucket.decisions[k].count,0);
  const top = definite.find(k=>bucket.decisions[k].count);
  const rest = ['unsure','legacy'].map(k=>bucket.decisions[k].count ?
    decisionList(data,decisionNames[k],rows.filter(t=>decisionState(t)===k),bucket.decisions[k].amount):'').join('');
  return `<section class="decision-summary">
    <h3>今ならどうする？</h3>
    ${n ? `<p class="review-note">購入判断が決まった${n}件の内訳です。</p>
      <div class="decision-tabs" role="group" aria-label="過去の支出を切り替え">
      ${definite.map(k=>{
        const group=bucket.decisions[k];
        return `<button type="button" data-wallet-choice="${k}" aria-pressed="${k===top}">
          ${({same:'同じ選択',other:'別の選択',skip:'支払わない'})[k]}
          <strong>${group.count}件</strong>${reviewPercent(group.count,n)}%</button>`;
      }).join('')}</div>
      <div class="past-wallet" aria-live="polite">${decisionWallet(data,rows,bucket,top)}</div>` :
      '<p class="no-ratings">評価データがありません。</p>'}
    ${rest}
    <p class="category-counts">未回答 ${bucket.decisions.pending.count}件　対象外 ${bucket.decisions.excluded.count}件</p>
  </section>${detailAnalysis(data,rows,month)}`;
}

function categoryDecisions(bucket) {
  return `<p class="category-counts">${[...definite,'unsure','excluded','legacy'].map(k=>{
    const d=bucket.decisions[k];
    return d.count ? decisionNames[k]+' '+d.count+'件（'+formatCurrency(d.amount)+'円）' : '';
  }).filter(Boolean).join('、')}</p>`;
}
