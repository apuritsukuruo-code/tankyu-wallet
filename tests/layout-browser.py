"""Measure the rendered wallet, not only its model. Use isolated, disposable data."""
import runpy
import shutil
import tempfile
import threading
from http.server import ThreadingHTTPServer
from pathlib import Path

from playwright.sync_api import sync_playwright

support = runpy.run_path(str(Path(__file__).with_name('update-browser.py')))
sizes = [(320, 568), (375, 667), (390, 844), (393, 852), (430, 932), (768, 1024), (1024, 768)]
balances = [0, 1, 650, 1000, 6650, 30000, 999999]


def check_width(page):
    actual = page.evaluate('document.documentElement.scrollWidth')
    assert actual == page.viewport_size['width'], (page.viewport_size, actual)
    assert page.evaluate("""() => [...document.querySelectorAll('.app-tab, #spend-btn, .guide-launch, .cat-btn, .btn-action')]
      .every(b => b.offsetWidth >= 44 && b.offsetHeight >= 44)""")


def check(page, url):
    js, tap = page.evaluate, page.tap
    page.clock.set_fixed_time('2026-12-24T04:00:00Z')
    page.goto(url)
    tap('#welcome-own')
    tap('#home-tour')
    tap('#tour-skip')
    assert js("appData.periods.length === 0 && !demoMode")
    for w, h in sizes:
        page.set_viewport_size(dict(width=w, height=h))
        for yen in balances:
            js("""yen => {
              appData = createDefaultData();
              const p = ensurePeriod(appData, new Date(), yen || 1);
              if (!yen) appData.transactions.push(createTransaction(p.id, 1, 'fun', 'last'));
              showHomeScreen();
            }""", yen)
            check_width(page)
            assert js("""() => [...document.querySelectorAll('.denom-label')].reduce((sum, label) => {
              const [d,n] = label.textContent.replaceAll(',', '').split('円 ×').map(Number);
              const items = label.parentNode.querySelectorAll('.note-item, .coin-item');
              if (items.length !== Math.min(n, MAX_DISPLAY)) throw Error(label.textContent);
              return sum + d*n;
            },0)""") == yen
            assert page.is_disabled('#spend-btn') == (yen == 0)
            assert js("""() => {
              const nav = document.querySelector('.app-tabs').getBoundingClientRect();
              const rect = document.querySelector('#spend-btn').getBoundingClientRect();
              return innerWidth >= 768 || (Math.abs(nav.bottom-innerHeight) < 1 && rect.bottom <= nav.top);
            }"""), (w, yen, page.locator('#spend-btn').bounding_box())
        js("""() => {
          appData = createWalletDemo(new Date());
          const period = getCurrentPeriod(appData);
          for (let i = 0; i < 30; i++) {
            const category = { id: 'custom-' + i, name: 'W'.repeat(78) + i, hidden: false };
            appData.categories.push(category);
            appData.transactions.push(createTransaction(period.id, 10, category.id,
              'a'.repeat(60), new Date(Date.now() - 86400000)));
          }
          showHomeScreen();
        }""")
        check_width(page)
        assert page.inner_text('.tab-count').find('31') != -1
        tap('#spend-btn')
        check_width(page)
        page.fill('#spend-amount-input', '350')
        tap('[data-cat=custom-29]')
        assert page.get_attribute('[data-cat=custom-29]', 'aria-pressed') == 'true'
        page.once('dialog', lambda d: d.accept())
        tap('#spend-back-btn')
        tap('#review-tab')
        page.locator('.rated-list summary').first.tap()
        page.locator('.review-category-card summary').last.tap()
        assert page.locator('.rated-list[open] li').count() == 2
        check_width(page)
        tap('#settings-tab')
        tap('#wallet-category-title')
        check_width(page)
        tap('#home-tab')
        print('PASS', w, '7 balances, 30 custom categories, 31 pending, review details')
    page.set_viewport_size(dict(width=390, height=844))
    js("showReviewScreen()")
    tap('#review-pending')
    assert page.is_visible('#pending-review-back')
    tap('#pending-review-back')
    assert page.is_visible('.home-page')
    js("appData = createDefaultData(); ensurePeriod(appData,new Date(),1000); showHomeScreen()")
    tap('#spend-btn')
    page.fill('#spend-amount-input', '350')
    tap('[data-cat=fun]')
    js("""() => {const form = document.querySelector('#spend-form'); form.requestSubmit(); form.requestSubmit()}""")
    assert js("calcBalance(appData) === 650 && appData.transactions.length === 1")
    assert page.is_visible('.wallet-overlay .note-item--denom-1000')
    tap('#settings-tab')
    tap('#home-tab')
    assert page.locator('.coin-item').count() == 3
    assert not page.locator('.wallet-overlay').count()
    print('PASS pending route, double submit, switching tabs during animation')


if __name__ == '__main__':
    with tempfile.TemporaryDirectory() as tmp, sync_playwright() as pw:
        support['prepare_site'](Path(tmp))
        with ThreadingHTTPServer(('127.0.0.1', 0), support['Handler']) as server:
            server.site = Path(tmp)
            threading.Thread(target=server.serve_forever, daemon=True).start()
            browser = pw.chromium.launch(executable_path=shutil.which('chromium'), headless=True)
            try:
                page = browser.new_page(is_mobile=True, has_touch=True, timezone_id='Asia/Tokyo')
                page.set_default_timeout(5000)
                errors = []
                page.on('pageerror', lambda e: errors.append(str(e)))
                check(page, f'http://127.0.0.1:{server.server_port}/')
                assert not errors, errors
            finally:
                browser.close()
                server.shutdown()
