"""Mobile regression checks using only an isolated local shell and disposable data."""
import json
import runpy
import shutil
import tempfile
import threading
from http.server import ThreadingHTTPServer
from pathlib import Path

from playwright.sync_api import sync_playwright

support = runpy.run_path(str(Path(__file__).with_name('update-browser.py')))
wait = support['wait']


def spend(page, amount, memo=''):
    page.tap('#spend-btn')
    page.fill('#spend-amount-input', str(amount))
    page.fill('#spend-memo-input', memo)
    page.tap('[data-cat=fun]')
    page.tap('#spend-submit-btn')
    page.wait_for_selector('.home-page')


def check(page, url):
    tap, fill, js = page.tap, page.fill, page.evaluate
    page.clock.set_fixed_time('2026-01-25T06:00:00Z')
    page.route('**/wallet-features.js', lambda route: route.abort(), times=1)
    page.goto(url)
    assert '再読み込み' in page.inner_text('body')
    assert js('localStorage.length') == 0
    tap('#app button')
    page.wait_for_selector('#welcome-own')
    wait(page, 'navigator.serviceWorker.controller != null')
    tap('#welcome-own')
    tap('#review-tab')
    assert page.locator('.review-category-card, .review-bar').count() == 0
    tap('#review-home')
    tap('#open-add-funds')
    fill('#add-funds-input', '1000')
    tap('#confirm-add-funds')
    spend(page, 400, 'A' * 60)
    assert js('document.documentElement.scrollWidth') == 375
    page.wait_for_timeout(450)
    tap('.btn-action--delete')
    page.wait_for_timeout(600)
    assert '削除しました' in page.inner_text('#undo-toast')
    tap('.undo-toast__btn')
    assert js('calcBalance(appData)') == 600
    spend(page, 500)
    page.reload()
    page.locator('.btn-action--delete').first.tap()
    page.wait_for_timeout(400)
    js('scrollTo(0,document.body.scrollHeight)')
    assert js("""() => {
      const edit = document.querySelector('.btn-action--edit'), rect = edit.getBoundingClientRect();
      return rect.height >= 44 && rect.bottom < document.querySelector('#undo-toast').getBoundingClientRect().top;
    }""")
    tap('.btn-action--edit')
    fill('.edit-form input[inputmode=numeric]', '900')
    tap('.edit-form button[type=submit]')
    tap('.undo-toast__btn')
    assert '残高が不足' in page.inner_text('#undo-toast')
    page.reload()
    assert js('calcBalance(appData)') == 100
    print('PASS cold load retry, empty review, long memo, consecutive toasts, edit + undo')

    tap('#spend-btn')
    fill('#spend-amount-input', '200')
    tap('#spend-submit-btn')
    assert page.is_visible('#spend-amount-error')
    fill('#spend-memo-input', '下書き')
    tap('[data-cat=fun]')
    page.once('dialog', lambda dialog: dialog.dismiss())
    page.go_back()
    assert page.input_value('#spend-memo-input') == '下書き'
    other = page.context.new_page()
    other.goto(url)
    other.tap('#open-add-funds')
    other.fill('#add-funds-input', '500')
    other.tap('#confirm-add-funds')
    wait(other, 'calcBalance(appData) === 600')
    other.close()
    page.bring_to_front()
    tap('#storage-update-notice button')
    assert page.input_value('#spend-amount-input') == '200'
    assert page.input_value('#spend-memo-input') == '下書き'
    assert '600' in page.inner_text('#balance-hint-amount')
    tap('#spend-submit-btn')
    assert js('calcBalance(appData)') == 400
    tap('#spend-btn')
    fill('#spend-amount-input', '50')
    page.once('dialog', lambda dialog: dialog.accept())
    page.go_back()
    page.wait_for_selector('.home-page')
    page.locator('.btn-action--edit').first.tap()
    fill('.edit-form input[inputmode=numeric]', '123')
    page.once('dialog', lambda dialog: dialog.dismiss())
    page.locator('.btn-action--edit').last.tap()
    assert page.input_value('.edit-form input[inputmode=numeric]') == '123'
    tap('.edit-form .btn--outline')
    print('PASS validation, back navigation, two-tab refresh, edit protection')

    page.clock.set_fixed_time('2026-01-26T06:00:00Z')
    page.reload()
    assert page.is_visible('#home-pending-review')
    assert page.locator('#spend-btn').bounding_box()['y'] < 400
    assert page.locator('#wallet-anim-wrapper').bounding_box()['y'] < 500
    js("""() => { Storage.prototype.setItem = () => { throw new DOMException('full','QuotaExceededError'); }; }""")
    previous = js('JSON.stringify(appData)')
    tap('.review-ans-btn--positive')
    assert '回答を保存できません' in page.inner_text('#undo-toast')
    assert previous == js('JSON.stringify(appData)')
    page.locator('.btn-action--delete').first.tap()
    assert '削除できません' in page.inner_text('#undo-toast')
    assert '閉じる' == page.inner_text('.undo-toast__btn')
    assert previous == js('JSON.stringify(appData)')
    page.reload()
    tap('#home-pending-review')
    tap('.review-ans-btn--positive')
    tap('#pending-review-back')
    assert js("appData.transactions.some(t=>t.satisfaction.status==='answered')")
    print('PASS pending review, quota failure, rollback and retry')

    tap('#settings-tab')
    print('375px settings height', js('document.documentElement.scrollHeight'))
    tap('#wallet-category-title')
    fill('#category-name-fun', '趣味')
    tap('#wallet-category-list li:first-child [data-category-action=down]')
    assert page.input_value('#category-name-fun') == '趣味'
    page.once('dialog', lambda dialog: dialog.dismiss())
    tap('#home-tab')
    assert page.input_value('#category-name-fun') == '趣味'
    tap('[data-category-id=fun] [data-category-action=rename]')
    tap('#data-settings-title')
    page.set_input_files('#import-json-input', dict(name='wallet.json', mimeType='application/json',
        buffer=json.dumps(js('appData')).encode()))
    page.wait_for_selector('#import-cancel-btn')
    assert js('document.activeElement.id') == 'import-cancel-btn'
    page.keyboard.press('Escape')
    tap('#notification-settings summary')
    page.set_viewport_size(dict(width=320, height=568))
    js("document.documentElement.style.fontSize='200%'")
    assert js('document.documentElement.scrollWidth') == 320
    tap('#home-tab')
    tap('.guide-launch')
    tap('#help-guide')
    assert js("""() => {
      const d = document.querySelector('#wallet-guide');
      return d.scrollWidth <= d.clientWidth && document.querySelector('#guide-next').getBoundingClientRect().right <= d.getBoundingClientRect().right;
    }""")
    tap('#guide-next')
    tap('#guide-skip')
    print('PASS category drafts, import focus, 200% text at 320px')
    page.reload()
    assert js("appData.categories.some(c=>c.name==='趣味')")
    js("""() => {
      const p = getCurrentPeriod(appData);
      p.added += 100000;
      for (let i = 0; i < 500; i++) {
        appData.transactions.push(createTransaction(p.id, 10, 'fun', 'B'.repeat(60), new Date(Date.now()-i*1000)));
      }
      if (!saveData(appData).ok) throw Error('save failed');
    }""")
    page.reload()
    assert page.locator('.history-item').count() == 502
    for width, height in [(320,568),(390,844),(768,1024),(1366,768)]:
        page.set_viewport_size(dict(width=width, height=height))
        assert js('document.documentElement.scrollWidth') == width
        assert page.locator('#spend-btn').bounding_box()['y'] < height
    tap('#spend-btn')
    fill('#spend-amount-input', '123')
    page.clock.set_fixed_time('2026-02-01T06:00:00Z')
    js("window.dispatchEvent(new Event('focus'))")
    tap('#spend-submit-btn')
    assert page.input_value('#spend-amount-input') == '123'
    assert '月が替わり' in page.inner_text('#spend-error-summary')
    print('PASS reload, 502 expenses, mobile/tablet/desktop widths, month change during input')


if __name__ == '__main__':
    with tempfile.TemporaryDirectory() as tmp, sync_playwright() as pw:
        support['prepare_site'](Path(tmp))
        with ThreadingHTTPServer(('127.0.0.1', 0), support['Handler']) as server:
            server.site = Path(tmp)
            threading.Thread(target=server.serve_forever, daemon=True).start()
            browser = pw.chromium.launch(executable_path=shutil.which('chromium'), headless=True)
            try:
                context = browser.new_context(viewport=dict(width=375, height=667), is_mobile=True,
                                        has_touch=True, timezone_id='Asia/Tokyo')
                page = context.new_page()
                page.set_default_timeout(5000)
                errors = []
                page.on('pageerror', lambda e: errors.append(str(e)))
                check(page, f'http://127.0.0.1:{server.server_port}/')
                assert not errors, errors
            finally:
                browser.close()
                server.shutdown()
