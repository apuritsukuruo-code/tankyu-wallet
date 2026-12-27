"""Exercise the real save handler, animation frames and Service Worker with a virtual clock."""
import runpy
import shutil
import tempfile
import threading
from http.server import ThreadingHTTPServer
from pathlib import Path

from playwright.sync_api import sync_playwright

support = runpy.run_path(str(Path(__file__).with_name('update-browser.py')))
cases = [(1, 1), (100, 35), (500, 500), (650, 150), (1000, 350), (5000, 1200),
         (10000, 1), (11650, 150), (30000, 12345), (999999, 123456)]


def check(page, url):
    js, tick = page.evaluate, page.clock.run_for
    page.clock.install(time='2026-12-24T04:00:00Z')
    page.goto(url)
    support['wait'](page, '!!navigator.serviceWorker.controller')
    page.clock.pause_at('2026-12-24T04:01:00Z')

    def hit(selector):
        js('s => document.querySelector(s).click()', selector)

    def seed(balance):
        assert js("""yen => {
          clearUndoState();
          appData = createDefaultData();
          appData.settings.monthlyBudget = yen;
          ensurePeriod(appData, new Date(), yen);
          showHomeScreen();
          return saveData(appData).ok;
        }""", balance)

    def spend(amount):
        hit('#spend-btn')
        page.fill('#spend-amount-input', str(amount))
        hit('[data-cat=fun]')
        js("""() => {
          const form = document.querySelector('#spend-form');
          document.querySelector('#spend-submit-btn').click();
          form.dispatchEvent(new Event('submit',{cancelable:true}));
        }""")

    def shown():
        return int(page.text_content('#balance-amount').replace(',', '').replace('円', '').strip())

    def settled(expected):
        assert shown() == expected
        assert page.locator('.wallet-overlay, [data-paying]').count() == 0
        assert js("""() => [...document.querySelectorAll('.denom-label')].reduce((sum, el) => {
          const [denom,count] = el.textContent.replaceAll(',', '').split('円 ×').map(Number);
          return sum + denom * count;
        },0)""") == expected
        assert js("document.documentElement.scrollWidth === innerWidth")

    for start in ['#welcome-try', '#help-tour', '#settings-tutorial']:
        if start == '#help-tour':
            seed(11650)
            hit('.guide-launch')
        if start == '#settings-tutorial':
            hit('#settings-tab')
        original = js('localStorage.getItem(STORAGE_KEY)')
        hit(start)
        for button in ['#spend-btn', '#tour-fill', '[data-cat=fun]', '#spend-submit-btn']:
            hit(button)
        tick(160)
        assert shown() == 1000 and page.is_visible('.wallet-overlay .note-item')
        assert page.inner_text('#tour-counter') == '4 / 6'
        tick(1200)
        assert not page.is_visible('#tour-review')
        tick(170)
        settled(650)
        assert page.is_visible('#tour-review')
        hit('#tour-review')
        hit('.tour-ratings button')
        hit('#tour-finish')
        hit('#tour-own')
        assert js('localStorage.getItem(STORAGE_KEY)') == original
    print('PASS animated onboarding and both replays, result timing, practice ratings isolated')
    page.set_viewport_size(dict(width=320, height=568))
    for before, amount in cases:
        seed(before)
        spend(amount)
        after = before - amount
        assert js('calcBalance(loadData().data)') == after
        assert js('appData.transactions.length') == 1
        assert shown() == before and js('!!activePayment')
        assert page.text_content('#spend-tray-slot') == f'−{amount:,}円'
        top = js("document.querySelector('#spend-btn').offsetTop")
        tick(170)
        assert shown() == before
        tick(250)
        if amount == 150:
            assert js("""() => [...document.querySelectorAll('.wallet-overlay [data-unit]')]
              .filter(g => getComputedStyle(g.querySelector('svg')).visibility === 'visible')
              .map(g => +g.dataset.unit)""") == [100, 50]
        samples = [before, shown()]
        for ms in [275, 225, 250, 190, 185]:
            tick(ms)
            samples.append(shown())
            assert js("document.querySelector('#spend-btn').offsetTop") == top
            assert js('document.documentElement.scrollWidth === innerWidth')
        assert samples == sorted(samples, reverse=True), samples
        settled(after)
        tick(950)
        assert not page.text_content('#spend-tray-slot')
    print('PASS ten payment cases, retained notes, monotonic frames, stable layout, receipt fade')

    seed(1004)
    spend(499)
    tick(1600)
    settled(505)
    hit('#review-tab')
    hit('#home-tab')
    assert page.inner_text('[data-unit="1"] .denom-label') == '1円 ×5'
    spend(5)
    tick(400)
    hit('#settings-tab')
    hit('#home-tab')
    settled(500)
    assert js('appData.transactions.length') == 2
    spend(501)
    assert page.is_visible('#spend-amount-error') and not js('!!activePayment')
    page.fill('#spend-amount-input', '150')
    js("""() => {
        window.originalWrite = Storage.prototype.setItem;
        Storage.prototype.setItem = () => {throw new DOMException('full','QuotaExceededError')};
    }""")
    hit('#spend-submit-btn')
    assert page.is_visible('#spend-error-summary')
    assert js('!activePayment && calcBalance(appData) === 500')
    js('() => { Storage.prototype.setItem = window.originalWrite; }')
    hit('#spend-submit-btn')
    tick(350)
    assert js('!!activePayment')
    page.context.set_offline(True)
    page.reload()
    settled(350)
    assert js('appData.transactions.length') == 3
    spend(50)
    tick(400)
    js("window.dispatchEvent(new Event('pagehide'))")
    settled(300)
    print('PASS noncanonical inventory, consecutive payments, navigation, failure, offline reload + pagehide')

    js('appData.settings.reduceMotion = true')
    spend(50)
    settled(250)
    assert page.text_content('#spend-tray-slot') == '300円 −50円'
    js('appData.settings.reduceMotion = false')
    page.emulate_media(reduced_motion='reduce')
    spend(100)
    settled(150)
    page.emulate_media(reduced_motion='no-preference')
    tick(2700)
    original = js('JSON.stringify(localStorage)')
    hit('#settings-tab')
    hit('#settings-demo')
    spend(150)
    assert shown() == 6650
    tick(1550)
    settled(6500)
    spend(6500)
    tick(1550)
    settled(0)
    hit('.wallet-demo-banner button')
    settled(150)
    assert js('JSON.stringify(localStorage)') == original
    js('appData.settings.reduceMotion = true')
    hit('#settings-tab')
    hit('#settings-demo')
    spend(150)
    settled(6500)
    assert page.text_content('#spend-tray-slot') == '6,650円 −150円'
    hit('.wallet-demo-banner button')
    settled(150)
    assert js('JSON.stringify(localStorage)') == original
    print('PASS motion preferences, offline demo to zero, normal storage restored')


if __name__ == '__main__':
    with tempfile.TemporaryDirectory() as tmp, sync_playwright() as pw:
        support['prepare_site'](Path(tmp))
        with ThreadingHTTPServer(('127.0.0.1', 0), support['Handler']) as server:
            server.site = Path(tmp)
            threading.Thread(target=server.serve_forever, daemon=True).start()
            browser = pw.chromium.launch(executable_path=shutil.which('chromium'), headless=True)
            try:
                page = browser.new_page(viewport=dict(width=390, height=844), is_mobile=True, has_touch=True, timezone_id='Asia/Tokyo')
                page.set_default_timeout(5000)
                page.set_default_navigation_timeout(30000)
                errors = []
                page.on('pageerror', lambda e: errors.append(str(e)))
                check(page, f'http://127.0.0.1:{server.server_port}/')
                assert not errors, errors
            finally:
                browser.close()
                server.shutdown()
