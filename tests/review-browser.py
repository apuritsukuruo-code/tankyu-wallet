"""Real review controls, including local-only recall and correction, in a disposable profile."""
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
    js, tap = page.evaluate, page.tap
    page.clock.set_fixed_time('2027-01-01T03:00:00Z')
    page.goto(url)
    support['wait'](page, '!!navigator.serviceWorker.controller')
    tap('#welcome-own')
    assert js("""() => {
      appData = createDefaultData();
      const p = ensurePeriod(appData, new Date(), 5000);
      const prior = ensurePeriod(appData, new Date(2026,11,31), 10000);
      appData.categories.push({id:'food',name:'食費',hidden:false});
      ['', '昼食のラーメン🍜', '<img src=x onerror=alert(1)>' + 'A'.repeat(30), 'お茶', 'お茶'].forEach((memo,i)=>{
        const tx = createTransaction(prior.id, 900, 'food', memo, new Date(2026,11,31,12,35+i));
        if(!i) {delete tx.createdAt; delete tx.occurredAt;}
        appData.transactions.push(tx);
      });
      const deleted = createTransaction(p.id, 900, 'food','削除済み');
      deleted.deletedAt = new Date().toISOString();
      appData.transactions.push(deleted);
      return saveData(appData).ok;
    }""")
    page.reload()

    def fit():
        assert js('document.documentElement.scrollWidth === innerWidth'), page.viewport_size
        assert js("""() => [...document.querySelectorAll('.review-ans-btn,#memo-suggestions button,.edit-rating')]
          .filter(b => b.getClientRects().length).every(b => b.offsetWidth >= 44 && b.offsetHeight >= 44)""")

    def score(n):
        tap('.previous-response')
        tap(f'.review-editor [data-score="{n}"]')
        tap('#rating-save')
    def answer(value):
        tap('.review-ans-btn--later' if value == 'later' else f'[data-value="{value}"]')
        page.wait_for_timeout(255)

    tap('#spend-btn')
    tap('[data-cat=food]')
    tap('#spend-memo-input')
    for w,h in sizes:
        page.set_viewport_size(dict(width=w, height=h))
        fit()
    items = page.locator('#memo-suggestions button')
    assert items.count() == 3 and items.first.inner_text() == 'お茶'
    items.first.tap()
    assert page.input_value('#spend-memo-input') == 'お茶'
    page.fill('#spend-memo-input','お茶とお菓子')
    tap('[data-cat=fun]')
    tap('#spend-memo-input')
    assert not items.count() and page.input_value('#spend-memo-input') == 'お茶とお菓子'
    page.once('dialog', lambda d: d.accept())
    tap('#spend-back-btn')
    print('PASS local suggestions, duplicates, edited draft, deleted items, six widths')

    tap('#home-pending-review')
    assert page.inner_text('#review-card-memo') == '食費'
    assert '記録時刻' not in page.inner_text('.review-when')
    assert '昨日・2026年12月31日' in page.inner_text('.review-when')
    assert '1 / 5' in page.inner_text('.review-progress')
    js("""() => {
      const old = document.querySelector('[data-value="same"]');
      old.click(); old.click();
      document.querySelector('[data-value="skip"]').click();
    }""")
    assert js("getPendingReviews(appData,new Date()).length === 4")
    assert page.inner_text('#review-card-memo') == '昼食のラーメン🍜'
    assert '記録時刻 12:36' in page.inner_text('.review-when')
    score(3)
    assert '2 / 5' in page.inner_text('.review-progress')
    answer('later')
    assert '3 / 5' in page.inner_text('.review-progress')
    assert '<img' in page.inner_text('#review-card-memo') and not page.locator('#review-card img').count()
    for w,h in sizes:
        page.set_viewport_size(dict(width=w, height=h))
        fit()
    js("""() => {window.write = Storage.prototype.setItem;
      Storage.prototype.setItem = () => {throw new DOMException('full','QuotaExceededError')};}""")
    answer('forgotten')
    assert '3 / 5' in page.inner_text('.review-progress')
    assert '回答を保存できません' in page.inner_text('#undo-toast')
    js('() => {Storage.prototype.setItem = window.write}')
    answer('forgotten')
    assert '4 / 5' in page.inner_text('.review-progress')
    assert '12:38' in page.inner_text('.review-when')
    answer('skip')
    score(1)
    assert '5 / 5' in page.inner_text('.review-progress')
    assert '12:39' in page.inner_text('.review-when')
    answer('other')
    score(2)
    assert '保留 1件' in page.inner_text('.review-end')
    assert '完了' not in page.inner_text('.review-end')
    tap('#review-results')
    assert page.input_value('#review-month') == js("appData.transactions[0].periodId")
    for w,h in sizes:
        page.set_viewport_size(dict(width=w, height=h))
        fit()
    assert '評価できた3件' in page.inner_text('.review-distribution')
    tap('.forgotten-list summary')
    assert '25%' in page.inner_text('.forgotten-share')
    assert '900円' in page.inner_text('.forgotten-list summary')
    tap('.review-category-card summary')
    assert '未回答 1件' in page.inner_text('.category-counts')
    print('PASS date-only, long unsafe text, emoji, double taps, fixed progress, quota rollback and totals')

    page.set_viewport_size(dict(width=320, height=568))
    before = js('JSON.stringify(appData.periods)')
    target = js('appData.transactions[2].id')
    for choice in (3, 2, 'forgotten'):
        page.locator(f'.rated-list[open] .edit-rating[data-tx-id="{target}"]').first.tap()
        assert '<img' in page.inner_text('.review-editor .edit-purchase')
        fit()
        if choice=='forgotten':
            tap('.review-editor [data-value="forgotten"]')
            tap('.review-editor [data-score="2"]')
        else:
            tap('.review-editor [data-value="other"]')
            tap(f'.review-editor [data-score="{choice}"]')
        tap('#rating-save')
        assert js('JSON.stringify(appData.periods)') == before
        assert js('calcBalance(appData)') == 5000
        assert js('calcBalance(appData,appData.transactions[0].periodId)') == 5500
        assert page.locator('.forgotten-list').count() == (1 if choice == 'forgotten' else 0)
        if choice != 'forgotten':
            assert js('appData.transactions[2].satisfaction.value') == choice
        assert js('appData.transactions[2].satisfaction.status') == ('forgotten' if choice == 'forgotten' else 'answered')
    page.reload()
    assert js("appData.transactions[2].satisfaction.status === 'forgotten'")
    tap('#home-pending-review')
    answer('later')
    assert '保留 1件' in page.inner_text('.review-end')
    tap('#review-return')
    tap('#home-pending-review')
    page.reload()
    assert '昼食のラーメン' in page.inner_text('#review-card-memo')
    page.context.set_offline(True)
    answer('same')
    assert '振り返りが完了' in page.inner_text('.review-end')
    tap('#review-return')
    page.reload()
    assert not page.locator('#home-pending-review').count()
    print('PASS correction across all lists, previous month, all deferred, re-entry, reload and offline completion')

    normal = js('localStorage.getItem(STORAGE_KEY)')
    tap('#settings-tab')
    tap('#settings-demo')
    tap('#spend-btn')
    tap('#spend-memo-input')
    assert 'お茶' not in page.inner_text('#memo-suggestions')
    tap('#spend-back-btn')
    tap('#home-pending-review')
    assert 'コンビニで飲み物' in page.inner_text('#review-card-memo')
    answer('forgotten')
    assert page.inner_text('#review-card-memo') == '楽しみ'
    answer('later')
    tap('#review-return')
    tap('.wallet-demo-banner button')
    assert js('!demoMode') and js('localStorage.getItem(STORAGE_KEY)') == normal
    print('PASS demo suggestions and responses isolated from normal wallet')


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
