"""Review timing, photo lifecycle and decision UX with local fixtures only."""
from pathlib import Path
import runpy
import sys
import shutil
import threading
import tempfile
from http.server import ThreadingHTTPServer
from playwright.sync_api import sync_playwright

support=runpy.run_path(str(Path(__file__).with_name('update-browser.py')))

def check(page,url):
    js, tap, fill, choose = page.evaluate, page.tap, page.fill, page.select_option
    page.clock.set_fixed_time('2027-01-10T03:00:00Z')
    page.goto(url)
    support['wait'](page,'!!navigator.serviceWorker.controller')
    tap('#welcome-own')
    assert js('appData.settings.reviewDays===3')

    def fit():
        for w,h in [(320,568),(375,667),(390,844),(393,852),(430,932),(768,1024)]:
            page.set_viewport_size(dict(width=w,height=h))
            assert js("""document.documentElement.scrollWidth===innerWidth &&
                [...document.querySelectorAll('dialog[open],.review-card,.expense-when,.decision-summary')].every(el=>
                el.scrollWidth<=el.clientWidth+1)"""), (w,h)
        page.set_viewport_size(dict(width=390,height=844))

    def shot(name,full=False):
        if len(sys.argv)<2:
            return
        js('scrollTo(0,0)')
        page.wait_for_timeout(420)
        page.screenshot(path=Path(sys.argv[1])/f'Visual-Wallet-110-{name}.png',full_page=full)

    def attach(index=0):
        # Exercise real browser decoding and downsampling using a local 4000px canvas.
        js("""async index=>{
          const canvas=document.createElement('canvas');
          canvas.width=index?1200:4000;canvas.height=index?2000:3000;
          const ctx=canvas.getContext('2d');
          ctx.fillStyle='#e1efff';ctx.fillRect(0,0,canvas.width,canvas.height);
          ctx.fillStyle='#19559a';ctx.font='bold 160px sans-serif';
          ctx.fillText('Visual Wallet',50,400);
          const file=new File([await new Promise(done=>canvas.toBlob(done))],'local.png',{type:'image/png'});
          const input=document.querySelectorAll('.photo-entry input')[index];
          const files=new DataTransfer();files.items.add(file);
          input.files=files.files;input.dispatchEvent(new Event('change',{bubbles:true}));
        }""",index)
        support['wait'](page,"document.querySelector('.photo-select')?.textContent==='写真を変更' && !!document.querySelector('.photo-entry img')")

    tap('#settings-tab')
    tap('#settings-demo')
    tap('#home-pending-review')
    fit()
    shot('After')
    tap('#pending-review-back')
    tap('#review-tab')
    fit()
    shot('SummaryAfter')
    tap('[data-wallet-choice=skip]')
    assert '1,250' in page.inner_text('.past-wallet')
    tap('.decision-analysis .rated-list summary')
    assert 'スイーツ' in page.locator('.decision-analysis .rated-list').first.inner_text()
    tap('#elapsed-analysis summary')
    fit()
    tap('.wallet-demo-banner button')
    assert js('appData.transactions.length===0 && !demoMode')
    print('PASS demo, cross lists, wallet switch, elapsed analysis, six widths')

    tap('#open-add-funds')
    fill('#add-funds-input','10000')
    tap('#confirm-add-funds')
    tap('#settings-tab')
    tap('#review-preferences summary')
    choose('#review-preferences select','5')
    tap('#wallet-category-title')
    fill('#wallet-category-name','書籍')
    choose('#wallet-category-add select','7')
    tap('#wallet-category-add button')
    assert js('appData.categories.at(-1).reviewDays===7')
    fit()
    tap('#home-tab')
    tap('#spend-btn')
    fill('#spend-amount-input','900')
    fill('#spend-memo-input','英語の参考書')
    tap('[data-cat^=custom]')
    fill('.expense-date','2027-01-06')
    assert '7日後' in page.inner_text('.timing-summary')
    assert not page.is_visible('.at-entry')
    tap('.entry-timing summary')
    choose('.entry-timing select','3')
    assert page.is_visible('.at-entry')
    tap('.entry-timing summary')
    page.set_input_files('.photo-entry input:first-of-type',dict(name='bad.heic',mimeType='image/heic',buffer=b'bad'))
    page.wait_for_selector('.photo-entry [role=alert]:not(:empty)')
    attach()
    # The storage refresh button rebuilds the entire form against newer data.
    js('showStorageUpdateNotice()')
    tap('#storage-update-notice button')
    assert page.is_visible('.photo-entry img') and page.is_visible('.at-entry')
    assert page.input_value('.entry-timing select')=='3'
    fit()
    tap('#spend-submit-btn')
    page.wait_for_selector('#home-pending-review')
    assert js("""appData.transactions.length===1 && appData.transactions[0].firstDue==='2027-01-09' &&
      !localStorage.getItem(STORAGE_KEY).includes('base64') && calcBalance(appData)===9100""")
    assert js("""async()=>{
      const blob=await getPhoto(appData.transactions[0].photoId);
      const bitmap=await createImageBitmap(blob);
      return blob.type==='image/jpeg' && bitmap.width===1280 && bitmap.height===960;
    }""")
    tap('#settings-tab')
    tap('#wallet-category-title')
    choose('[data-category-id^=custom] select','0')
    tap('[data-category-id^=custom] [data-category-action=rename]')
    tap('#data-settings-title')
    support['wait'](page,"document.getElementById('photo-usage').textContent.includes('1枚')")
    page.context.set_offline(True)
    page.reload()
    assert js("appData.categories.at(-1).reviewDays===0 && appData.transactions[0].reviewDays===3")
    tap('#home-pending-review')
    page.wait_for_selector('.photo-view img')
    tap('.photo-view')
    assert page.is_visible('.photo-viewer img')
    tap('.photo-viewer button')
    tap('[data-value=unsure]')
    choose('.retry-days','7')
    tap('dialog[open] .btn--primary')
    assert js("appData.transactions[0].decision.next==='2027-01-17' && !getPendingReviews(appData,new Date()).length")
    tap('#review-results')
    tap('.decision-summary .rated-list summary')
    tap('.rated-list[open] .edit-rating')
    tap('.review-editor [data-value=skip]')
    tap('[data-score="3"]')
    tap('.review-reasons summary')
    tap('.review-reasons label:first-of-type')
    tap('.review-reasons label:nth-of-type(2)')
    fill('.review-editor textarea','次回は図書館も見てみる')
    fit()
    tap('#rating-save')
    assert js("""appData.transactions[0].decision.history.length===2 &&
        appData.transactions[0].decision.value==='skip' && appData.transactions[0].decision.reasons.length===2 &&
        appData.transactions[0].satisfaction.value===3 &&
        appData.transactions[0].memo==='英語の参考書' &&
        decisionAnalysis(appData.transactions).pairs['3skip'].amount===900""")
    print('PASS timing precedence, compressed image, offline reload, zoom, postponement, optional score and reasons')
    tap('#home-tab')
    tap('.expense-details summary')
    page.wait_for_selector('.expense-details img')
    first=js('appData.transactions[0].photoId')
    tap('.btn-action--edit')
    attach(1)
    tap('.edit-form button[type=submit]')
    page.wait_for_selector('.edit-form',state='detached')
    assert not js('async key=>!!(await getPhoto(key))',first)
    assert js("appData.transactions[0].decision.value==='skip'")
    second=js('appData.transactions[0].photoId')
    tap('.btn-action--delete')
    tap('.undo-toast__btn')
    assert js('async key=>!!(await getPhoto(key))',second)
    tap('.btn-action--edit')
    tap('.photo-remove')
    tap('.edit-form button[type=submit]')
    assert not js('async key=>!!(await getPhoto(key))',second)
    tap('#spend-btn')
    fill('#spend-amount-input','100')
    tap('[data-cat=fun]')
    attach()
    js("""() => {window.originalPhotoWrite=photoTransaction;
      photoTransaction=()=>Promise.reject(new DOMException('full','QuotaExceededError'));}""")
    tap('#spend-submit-btn')
    page.wait_for_selector('.photo-entry [role=alert]:not(:empty)')
    assert page.input_value('#spend-amount-input')=='100' and js('appData.transactions.length===1')
    js('() => {photoTransaction=window.originalPhotoWrite;}')
    tap('.photo-remove')
    tap('#spend-submit-btn')
    assert js('appData.transactions.length===2 && appData.transactions[1].reviewDays===5')
    tap('#spend-btn')
    fill('#spend-amount-input','200')
    tap('[data-cat^=custom]')
    attach()
    tap('#spend-submit-btn')
    page.wait_for_selector('.home-page')
    assert js("decisionState(appData.transactions[2])==='excluded' && !scheduledReview(appData.transactions[2])")
    last=js('appData.transactions[2].photoId')
    tap('#spend-btn')
    fill('#spend-amount-input','350')
    tap('[data-cat=fun]')
    fill('.expense-date','2027-01-09')
    assert not page.is_visible('.at-entry')
    fill('.expense-date','2027-01-03')
    tap('[data-choice=skip]')
    tap('.entry-satisfaction summary')
    tap('[data-rating="3"]')
    tap('#spend-submit-btn')
    assert js('''appData.transactions[3].decision.value==="skip" && appData.transactions[3].satisfaction.value===3 &&
      !scheduledReview(appData.transactions[3]) && decisionAnalysis(appData.transactions).pairs["3skip"].count===2''')
    assert js('''() => {
      const backup=exportDataJson(appData);
      const imported=importDataJson(backup);
      return imported.ok && !backup.includes('base64') && imported.data.transactions[2].photoId===appData.transactions[2].photoId &&
        imported.data.transactions[3].decision.source==='at-entry';
    }''')
    print('PASS simultaneous retroactive decision and satisfaction, backup references')
    tap('#settings-tab')
    tap('#data-settings-title')
    tap('#reset-step1-btn')
    tap('#reset-confirm-btn')
    assert js('appData.transactions.length===0')
    assert not js('async key=>!!(await getPhoto(key))',last)
    print('PASS history, photo replacement, delete and undo, storage failure, exclusion and full reset')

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
