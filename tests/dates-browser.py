"""Local-only dated expense flows. Optional argument is the screenshot directory."""
import runpy
import shutil
import sys
import tempfile
import threading
from http.server import ThreadingHTTPServer
from pathlib import Path

from playwright.sync_api import sync_playwright

support = runpy.run_path(str(Path(__file__).with_name('update-browser.py')))


def check(page, url):
    js, tap, fill = page.evaluate, page.tap, page.fill
    page.clock.set_fixed_time('2027-01-05T10:59:00Z')
    page.goto(url)
    support['wait'](page, '!!navigator.serviceWorker.controller')
    tap('#welcome-own')

    def fit():
        for w,h in [(320,568),(375,667),(390,844),(393,852),(430,932),(768,1024)]:
            page.set_viewport_size(dict(width=w,height=h))
            assert js("""document.documentElement.scrollWidth===innerWidth &&
              [...document.querySelectorAll('.expense-when,#quick-sheet')].every(e=>e.scrollWidth<=e.clientWidth+1)"""), (w,h)
        page.set_viewport_size(dict(width=390,height=844))

    def shot(name):
        if len(sys.argv)<2:
            return
        page.wait_for_timeout(380)
        page.screenshot(path=Path(sys.argv[1])/f'Visual-Wallet-190-{name}.png',full_page=name!="Quick")

    def set_time(value):
        hour, minute = value.split(':')
        page.select_option('.expense-hour',hour)
        page.select_option('.expense-minute',minute)

    def fields(amount='900', memo='友達とラーメン'):
        fill('#spend-amount-input',amount)
        fill('#spend-memo-input',memo)
        tap('[data-cat=fun]')

    def new_wallet():
        js("""() => {
          clearUndoState();
          appData = createDefaultData();
          appData.settings.reviewDays=1;
          const p=ensurePeriod(appData,new Date(2026,11,1),10000);
          const tx=createTransaction(p.id,7000,'invest','冬期講習',new Date(2026,11,8));
          tx.satisfaction={status:'answered',value:3,answeredAt:new Date(2026,11,10).toISOString(),needsReview:false};
          appData.transactions.push(tx);
          prepareMonthlyBudget(appData,new Date(),5000,{mode:'full'});
          appData.settings.entry={favorites:[{amount:150,memo:'飲み物',categoryId:'essential'}]};
          if(!saveData(appData).ok) throw Error('seed');
          showHomeScreen();
        }""")

    tap('#past-spend')
    fields('50','')
    fill('.expense-date','2024-02-29')
    tap('#spend-submit-btn')
    assert js('!getCurrentPeriod(appData) && appData.periods[0].historyOnly && calcBalance(appData)===0')
    tap('#review-tab')
    assert '予算未設定' in page.inner_text('#review-month')
    assert '50' in page.inner_text('.review-total')
    tap('#home-tab')
    tap('#past-spend')
    fields('100','水')
    tap('#spend-submit-btn')
    assert js('!getCurrentPeriod(appData) && calcBalance(appData)===0')
    tap('#open-add-funds')
    assert '記録済み支出 100円' in page.inner_text('#add-funds-dialog')
    fill('#add-funds-input','80')
    tap('#confirm-add-funds')
    page.wait_for_selector('#add-funds-error:visible')
    assert js('!getCurrentPeriod(appData)')
    fill('#add-funds-input','500')
    tap('#confirm-add-funds')
    page.wait_for_selector('#add-funds-dialog',state='hidden')
    assert js('calcBalance(appData)===400 && appData.periods.length===2')
    new_wallet()
    tap('#spend-btn')
    assert not page.is_visible('.at-entry')
    fields()
    tap('.time-open')
    set_time('20:01')
    tap('#spend-submit-btn')
    assert page.is_visible('.when-error') and js('appData.transactions.length===1')
    tap('.time-clear')
    tap('[data-day=yesterday]')
    assert page.is_visible('.at-entry')
    tap('.entry-satisfaction summary')
    tap('[data-rating="3"]')
    tap('[data-rating="3"]')
    assert js("document.querySelector('#spend-form').readWhen().answer===null")
    tap('[data-choice="forgotten"]')
    tap('[data-day=today]')
    assert js("document.querySelector('#spend-form').readWhen().answer===null")
    js('scrollTo(0,0)')
    assert not page.is_visible('#spend-error-summary')
    shot('Today')
    tap('[data-day=yesterday]')
    tap('.time-open')
    set_time('12:35')
    tap('[data-rating="3"]')
    fit()
    js('scrollTo(0,0)')
    shot('Yesterday')
    js('''() => {
      window.originalWrite = Storage.prototype.setItem;
      Storage.prototype.setItem = function(k,v) {
        if (k === STORAGE_KEY) throw new DOMException('Test','QuotaExceededError');
        window.originalWrite.call(this,k,v);
      };
    }''')
    tap('#spend-continue')
    assert js('appData.transactions.length===1 && calcBalance(appData)===8000 && !activePayment')
    assert page.input_value('#spend-amount-input')=='900'
    js('() => { Storage.prototype.setItem = window.originalWrite; }')
    tap('#spend-continue')
    assert js("""appData.transactions.at(-1).satisfaction.value===3 &&
     appData.transactions.at(-1).spentTime==='12:35' && calcBalance(appData)===7100 &&
     !activePayment && document.activeElement.id==='spend-amount-input'""")
    assert page.input_value('.expense-date')=='2027-01-04'
    for field in ['.expense-hour','.expense-minute','#spend-amount-input','#spend-memo-input']:
        assert not page.input_value(field)
    assert not page.locator('[aria-pressed=true]').count()
    fields('150','飲み物')
    tap('[data-choice="forgotten"]')
    tap('#spend-continue')
    assert js("appData.transactions.at(-1).satisfaction.status==='forgotten'")
    fields('250','バス代')
    tap('#spend-submit-btn')
    tap('.review-now')
    assert 'バス代' in page.inner_text('#review-card-memo')
    assert '昨日' in page.inner_text('.review-when') and '記録時刻' not in page.inner_text('.review-when')
    tap('.review-ans-btn--other')
    tap('#review-return')
    tap('#spend-btn')
    assert page.input_value('.expense-date')=='2027-01-05'
    tap('#spend-back-btn')
    print('PASS archive without budget, leap year, date/time validation, optional ratings, batch and review shortcut')

    new_wallet()
    tap('.quick-choice')
    assert page.input_value('.expense-date')=='2027-01-05'
    tap('[data-day=yesterday]')
    tap('#quick-edit')
    assert page.input_value('.expense-date')=='2027-01-04'
    tap('#quick-save')
    tap('.undo-toast__btn')
    assert js('calcBalance(appData)===8000')
    tap('.quick-choice')
    fill('.expense-date','2026-12-28')
    fit()
    shot('Quick')
    prompts=[]
    def cancel(d):
        prompts.append(d.message)
        d.dismiss()
    page.once('dialog',cancel)
    tap('#quick-save')
    assert '3,000円 → 2,850円' in prompts[0] and js('calcBalance(appData)===8000')
    page.once('dialog',lambda d:d.accept())
    tap('#quick-save')
    assert js('calcBalance(appData)===7850 && !activePayment')
    page.once('dialog',lambda d:d.accept())
    tap('.undo-toast__btn')
    assert js('calcBalance(appData)===8000')
    print('PASS quick sheet, carry confirmation, cancellation, undo, no current-month animation')

    tap('#spend-btn')
    fields('1000','年末の食事')
    fill('.expense-date','2026-12-31')
    tap('.entry-satisfaction summary')
    tap('[data-rating="3"]')
    page.once('dialog',lambda d:d.accept())
    tap('#spend-submit-btn')
    assert js('calcBalance(appData)===7000 && !activePayment')
    page.reload()
    assert '年末の食事' in page.locator('.history-item').first.inner_text()
    tap('.expense-details summary')
    assert '2027/01/05' in page.locator('.expense-details').first.inner_text()
    tap('.btn-action--edit')
    tap('[data-day=today]')
    page.once('dialog',cancel)
    tap('.edit-form button[type=submit]')
    assert '回答' in prompts[-1] and js('appData.transactions.at(-1).satisfaction.value===3')
    page.on('dialog',lambda d:d.accept())
    tap('.edit-form button[type=submit]')
    assert js("""appData.transactions.at(-1).localDate==='2027-01-05' &&
      appData.transactions.at(-1).satisfaction.status==='pending' && calcBalance(appData)===7000""")
    tap('.btn-action--edit')
    fill('.expense-date','2026-12-30')
    tap('.time-open')
    set_time('12:40')
    tap('.edit-form button[type=submit]')
    assert js('calcBalance(appData)===7000 && getPendingReviews(appData,new Date()).length===1')
    tap('.btn-action--delete')
    assert js('calcBalance(appData)===8000')
    tap('.undo-toast__btn')
    assert js('calcBalance(appData)===7000')
    page.context.set_offline(True)
    page.reload()
    tap('#home-pending-review')
    assert '12:40' in page.inner_text('.review-when')
    shot('Review')
    tap('.review-ans-btn--forgotten')
    tap('#review-results')
    assert '8,000' in page.inner_text('.review-total')
    print('PASS previous year, move dates, protect answer, delete/undo, offline restart, stats')

    tap('#home-tab')
    tap('#spend-btn')
    fields('10','テスト')
    page.clock.set_fixed_time('2027-01-05T15:01:00Z')
    tap('#spend-submit-btn')
    assert '日付が変わり' in page.inner_text('#spend-error-summary')
    tap('[data-day=yesterday]')
    tap('#spend-submit-btn')
    assert js('appData.transactions.at(-1).localDate==="2027-01-05"')
    page.context.set_offline(False)
    tap('#settings-tab')
    tap('#settings-demo')
    before = js('localStorage.getItem(STORAGE_KEY)')
    tap('#spend-btn')
    fields('75','デモ')
    tap('[data-day=yesterday]')
    tap('#spend-submit-btn')
    assert js('demoMode && calcBalance(appData)===6575')
    tap('.wallet-demo-banner button')
    assert before == js('localStorage.getItem(STORAGE_KEY)')
    print('PASS midnight guard and demo separation')

if __name__ == '__main__':
    with tempfile.TemporaryDirectory() as tmp, sync_playwright() as pw:
        support['prepare_site'](Path(tmp))
        with ThreadingHTTPServer(('127.0.0.1', 0), support['Handler']) as server:
            server.site = Path(tmp)
            threading.Thread(target=server.serve_forever, daemon=True).start()
            browser = pw.chromium.launch(executable_path=shutil.which('chromium'), headless=True)
            try:
                page = browser.new_page(viewport=dict(width=390, height=844), is_mobile=True, has_touch=True, timezone_id='Asia/Tokyo', locale='ja-JP')
                page.set_default_timeout(10000)
                page.set_default_navigation_timeout(30000)
                errors = []
                page.on('pageerror', lambda e: errors.append(str(e)))
                check(page, f'http://127.0.0.1:{server.server_port}/')
                assert not errors, errors
            finally:
                browser.close()
                server.shutdown()
