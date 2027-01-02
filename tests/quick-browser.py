"""Exercise 1.8.1 on a disposable origin with touch input and local-only test data."""
import runpy
import shutil
import tempfile
import threading
from http.server import ThreadingHTTPServer
from pathlib import Path

from playwright.sync_api import sync_playwright

support = runpy.run_path(str(Path(__file__).with_name('update-browser.py')))
sizes = [(320, 568), (375, 667), (390, 844), (393, 852), (430, 932), (768, 1024)]


def check(page, url):
    js, tap, fill = page.evaluate, page.tap, page.fill
    page.clock.set_fixed_time('2026-12-28T04:00:00Z')
    page.goto(url)
    support['wait'](page, '!!navigator.serviceWorker.controller')
    tap('#welcome-own')
    assert not page.locator('.quick-home').count()
    assert js("""() => {
      appData = createDefaultData();
      const p = ensurePeriod(appData, new Date(), 9000);
      appData.appVersion = '1.8.0';
      const original = createTransaction(p.id,150,'fun','飲み物',new Date(2026,11,27,9));
      original.satisfaction = {status:'answered', value:3, answeredAt:new Date().toISOString(), needsReview:false};
      appData.transactions.push(original);
      return saveData(appData).ok;
    }""")
    page.reload()
    original = js('JSON.stringify(appData.transactions[0])')
    assert not page.locator('.quick-home').count()
    tap('.repeat-spend')
    assert js('hasWalletDraft()')
    fill('#quick-amount', '130')
    page.once('dialog',lambda d:d.dismiss())
    tap('#quick-close')
    assert page.input_value('#quick-amount')=='130'
    fill('#quick-amount', '150')
    js("""() => {
      window.realWrite=Storage.prototype.setItem;
      Storage.prototype.setItem=()=>{throw new DOMException('full','QuotaExceededError')};
    }""")
    tap('#quick-save')
    assert page.is_visible('#quick-error') and js('!activePayment && appData.transactions.length===1')
    js('() => { Storage.prototype.setItem=window.realWrite; }')
    js("""() => {const b=document.getElementById('quick-save'); b.click(); b.click()}""")
    assert js("""appData.transactions.length===2 && appData.transactions[0].id!==appData.transactions[1].id &&
      appData.transactions[1].createdAt===new Date().toISOString() &&
      appData.transactions[1].satisfaction.status==='pending' && calcBalance(appData)===8700""")
    assert original == js('JSON.stringify(appData.transactions[0])')
    assert page.locator('.quick-choice').count() == 1
    tap('.undo-toast__btn')
    assert js('calcBalance(appData)===8850 && !planWalletReminders(appData,"20:00",new Date()).length')
    assert not page.locator('.quick-home').count()

    tap('#spend-btn')
    assert js('document.activeElement.id==="spend-amount-input" && document.activeElement.inputMode==="numeric"')
    for n in (2,1,1):
        tap(f'.amount-keys button:nth-child({n})')
    assert page.input_value('#spend-amount-input') == '700'
    tap('.amount-keys button:last-child')
    for value in ('','-90','3.5','1,000,000'):
        fill('#spend-amount-input',value)
        tap('#spend-submit-btn')
        assert page.is_visible('#spend-amount-error')
    fill('#spend-amount-input','１，２００')
    tap('[data-cat=fun]')
    assert page.input_value('#spend-amount-input') == '1,200'
    fill('#spend-memo-input','飲')
    tap('#memo-suggestions button')
    assert page.input_value('#spend-memo-input') == '飲み物'
    page.once('dialog',lambda d:d.accept())
    tap('#spend-back-btn')
    assert js('calcBalance(appData)===8850')
    print('PASS legacy, new ID/date, double tap, undo, amount keys, validation, memo filter, cancel')

    tap('.repeat-spend')
    tap('#quick-save')
    tap('.quick-star')
    tap('#quick-save')
    assert page.locator('#favorite-list .quick-row').count() == 1
    assert not page.locator('#auto-list').count()
    tap('#favorite-add')
    fill('#quick-amount','５００')
    page.select_option('#quick-category','memory')
    fill('#quick-memo','<img src=x>' + '🍜'*20)
    tap('#quick-save')
    tap('#favorite-list [aria-label$="下へ"]:enabled')
    assert not page.locator('#favorite-list img').count()
    assert js('entrySettings(appData).favorites[0].amount===500 && calcBalance(appData)===8700')
    tap('#favorite-list [aria-label$="編集"]')
    fill('#quick-memo','昼食')
    tap('#quick-save')
    tap('#quick-close')
    page.reload()
    assert '昼食' in page.locator('.quick-choice').first.inner_text()
    assert js("""() => {
      for(const action of ['rename','delete']){
        appData.categories=changeWalletCategories(appData,{action,id:'memory',name:'食費'}).categories;
        if(action==='rename' && walletCategoryName(appData,entrySettings(appData).favorites[0])!=='食費')return false;
      }
      showHomeScreen(); return !walletCategoryAllowed(appData,'memory');
    }""")
    assert page.locator('.quick-choice').count()==1
    tap('#quick-manage')
    tap('#favorite-list [aria-label$="編集"]')
    tap('#quick-save')
    assert page.is_visible('#quick-error')
    page.select_option('#quick-category','essential')
    tap('#quick-save')
    tap('#favorite-list [aria-label$="編集"]')
    page.once('dialog',lambda d:d.accept())
    tap('#favorite-remove')
    assert js('entrySettings(appData).favorites.length===1 && calcBalance(appData)===8700')
    tap('#quick-close')
    tap('.quick-choice')
    tap('#quick-amount')
    page.keyboard.type('180')
    assert page.input_value('#quick-amount') == '180'
    tap('#quick-save')
    tap('.quick-choice')
    fill('#quick-amount','999999')
    tap('#quick-save')
    assert '残高' in page.inner_text('#quick-error')
    tap('#quick-edit')
    fill('#quick-amount','180')
    page.select_option('#quick-category','essential')
    fill('#quick-memo','パン')
    tap('#quick-save')
    assert js("calcBalance(appData)===8340 && appData.transactions.at(-1).memo==='パン'")
    tap('.undo-toast__btn')
    assert js("calcBalance(appData)===8520 && appData.transactions.at(-2).deletedAt===null")
    print('PASS favorites, reordering, category changes, reload, changed amount, insufficient funds, consecutive entries')

    js("""() => {
      for(let i=0;i<9;i++)appData.categories.push({id:'extra'+i,name:'長い名前'.repeat(15)+i,hidden:false});
      const p=getCurrentPeriod(appData);
      for(let i=0;i<36;i++)appData.transactions.push(createTransaction(p.id,10+i%3,
        'extra'+(i%3),i%3?'A'.repeat(58)+(i%3):'',new Date(2026,11,27,9,i)));
      saveData(appData);showHomeScreen();
    }""")
    assert page.locator('.quick-choice').count()==3
    tap('#quick-manage')
    tap('#auto-list [aria-label$="非表示"]')
    assert js('entrySettings(appData).hidden.length===1')
    tap('#quick-sheet summary')
    tap('#hidden-list button')
    assert js('entrySettings(appData).hidden.length===0')
    tap('#quick-close')

    def fit():
        for w,h in sizes:
            page.set_viewport_size(dict(width=w,height=h))
            assert js("""document.documentElement.scrollWidth===innerWidth &&
              [...document.querySelectorAll('#quick-sheet,.quick-grid,.category-shortcuts,.amount-keys')]
               .every(e=>e.scrollWidth<=e.clientWidth+1)"""), (w,h)
            assert js("""[...document.querySelectorAll('.quick-choice,.amount-keys button,#quick-sheet button')]
              .filter(e=>e.getClientRects().length).every(e=>e.offsetHeight>=44 && e.offsetWidth>=44)"""), (w,h)
        page.set_viewport_size(dict(width=390,height=844))

    fit()
    page.locator('.quick-choice').nth(1).tap()
    fit()
    tap('#quick-edit')
    fit()
    tap('#quick-close')
    tap('#quick-manage')
    fit()
    tap('#quick-close')
    tap('#spend-btn')
    fit()
    assert not page.locator('[aria-pressed=true]').count()
    tap('.category-shortcuts button')
    assert page.locator('.cat-btn[aria-pressed=true]').count()==1
    chosen = page.get_attribute('.cat-btn[aria-pressed=true]', 'data-cat')
    js('showStorageUpdateNotice()')
    tap('#storage-update-notice button')
    assert page.get_attribute('.cat-btn[aria-pressed=true]', 'data-cat')==chosen
    page.once('dialog', lambda d:d.accept())
    tap('#spend-back-btn')
    tap('#settings-tab')
    tap('#entry-options summary')
    for option in ['quick','suggestions','amounts']:
        tap(f'[data-entry={option}]')
    tap('#entry-manage')
    tap('#quick-close')
    tap('#home-tab')
    assert not page.locator('.quick-home').count()
    tap('#spend-btn')
    tap('#spend-memo-input')
    assert not page.locator('.amount-keys,.category-shortcuts,#memo-suggestions button').count()
    tap('#spend-back-btn')
    tap('#home-pending-review')
    tap('#recent-three')
    assert js('reviewSession.ids.length===3 && reviewSession.ids[0]===appData.transactions.at(-1).id')
    for choice in ['same','later','forgotten']:
        tap('.review-ans-btn--later' if choice=='later' else f'[data-value="{choice}"]')
    assert page.is_visible('.review-end')
    assert js('getPendingReviews(appData,new Date()).length===34')
    tap('#review-return')
    print('PASS hide/restore, all six widths, long labels, settings, 3 of 36 reviews including deferral')
    page.context.set_offline(True)
    page.reload()
    assert js('!entrySettings(appData).quick')
    before = js('JSON.stringify(localStorage)')
    tap('#settings-tab')
    tap('#settings-demo')
    tap('.quick-choice')
    tap('#quick-save')
    assert js('calcBalance(appData)===6500 && demoMode')
    tap('.wallet-demo-banner button')
    assert js('JSON.stringify(localStorage)')==before
    assert js('!demoMode && !entrySettings(appData).quick')
    print('PASS offline restart and demo isolation')

if __name__ == '__main__':
    with tempfile.TemporaryDirectory() as tmp, sync_playwright() as pw:
        support['prepare_site'](Path(tmp))
        with ThreadingHTTPServer(('127.0.0.1', 0), support['Handler']) as server:
            server.site = Path(tmp)
            threading.Thread(target=server.serve_forever, daemon=True).start()
            browser = pw.chromium.launch(executable_path=shutil.which('chromium'), headless=True)
            try:
                page = browser.new_page(viewport=dict(width=390, height=844), is_mobile=True, has_touch=True, timezone_id='Asia/Tokyo')
                page.set_default_timeout(10000)
                page.set_default_navigation_timeout(30000)
                errors = []
                page.on('pageerror', lambda e: errors.append(str(e)))
                check(page, f'http://127.0.0.1:{server.server_port}/')
                assert not errors, errors
            finally:
                browser.close()
                server.shutdown()
