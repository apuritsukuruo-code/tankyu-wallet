"""Run the actual spending tutorial on an isolated origin. Optional argument: screenshot folder."""
import json
import runpy
import shutil
import sys
import tempfile
import threading
from http.server import ThreadingHTTPServer
from pathlib import Path

from playwright.sync_api import sync_playwright

support = runpy.run_path(str(Path(__file__).with_name("update-browser.py")))
wait = support["wait"]
steps = ["#welcome-try", "#spend-btn", "#tour-fill", "[data-cat=fun]", "#spend-submit-btn"]
storage = "() => ({...localStorage})"
balance = "calcBalance(appData, getCurrentPeriod(appData).id)"


def screenshot(page, name):
    if len(sys.argv) > 1:
        page.wait_for_timeout(220)  # Let the browser tap feedback clear.
        page.screenshot(path=Path(sys.argv[1]) / (name + ".png"))


def check_step(page, number):
    if number == 5:
        page.wait_for_selector("#tour-review")
    progress = page.evaluate("document.querySelector('#tour-progress').value")
    assert progress in ([1, 2] if number == 1 else [5] if number == 5 else [3])
    assert page.inner_text("#tour-counter") == f"{progress} / 6"
    assert not page.locator("dialog[open]").count()
    if number == 5:
        assert page.text_content("#balance-amount").replace(" ", "") == "650円"
        assert page.locator(".coin-group .denom-label").all_text_contents() == ["500円 ×1", "100円 ×1", "50円 ×1"]
        assert not page.locator("#tour-tip").count()
        return
    # Measure actual positions, including after resizing the viewport or fonts.
    page.evaluate("() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done())))")
    result = page.evaluate("""() => {
      const box = s => document.querySelector(s).getBoundingClientRect();
      const target = box('.tour-target'), tip = box('#tour-tip'), stage = box('.tour-stage');
      const cx = target.x + target.width / 2, cy = target.y + target.height / 2;
      return {
        hit: document.elementFromPoint(cx, cy)?.closest('.tour-target') != null,
        overlap: target.bottom > tip.top && tip.bottom > target.top,
        left: Math.min(tip.x, target.x) - stage.x,
        right: stage.right - Math.max(tip.right, target.right),
        top: Math.min(tip.y, target.y) - stage.y,
        bottom: stage.bottom - Math.max(tip.bottom, target.bottom),
      };
    }""")
    assert result["hit"] and not result["overlap"], (number, result)
    assert min(result[k] for k in ["left", "right", "top", "bottom"]) >= -1, (number, result)
    assert page.locator(".tour-stage :is(button,input):enabled:not(.tour-target,#tour-fill)").count() == 0


def advance(page, number=5):
    for n, selector in enumerate(steps[:number], 1):
        if n == 1 and not page.is_visible(selector):
            page.tap(".guide-launch")
            selector = "#help-tour"
        page.tap(selector)
        check_step(page, n)


def clean(page):
    assert page.evaluate("""!walletTour.active && !document.querySelector('.tour, #tour-tip, .tour-active')
        && !document.querySelector('#app').style.height && getComputedStyle(document.body).overflow !== 'hidden'""")


def fresh(page, url):
    page.goto(url)
    wait(page, "navigator.serviceWorker.controller != null")
    assert page.is_visible("#welcome-try") and page.is_visible(".home-page")
    assert page.is_visible("#wallet-welcome[open]") and not page.locator("#setup-form").count()
    screenshot(page, "00-welcome")
    assert page.evaluate(storage) == {}
    page.tap("#welcome-try")
    check_step(page, 1)
    assert page.is_visible(".note-item--denom-1000")
    screenshot(page, "01-spend")
    page.tap("#spend-btn")
    check_step(page, 2)
    screenshot(page, "02-amount")
    page.fill("#spend-amount-input", "3500")
    page.evaluate("document.getElementById('spend-form').requestSubmit()")
    check_step(page, 2)
    page.fill("#spend-amount-input", "３５０")
    check_step(page, 3)
    screenshot(page, "03-category")
    page.tap("[data-cat=fun]")
    check_step(page, 4)
    screenshot(page, "04-submit")
    page.evaluate("window.oldForm = document.getElementById('spend-form')")
    page.tap("#spend-submit-btn")
    page.evaluate("oldForm.dispatchEvent(new Event('submit',{cancelable:true}))")
    assert page.is_visible(".wallet-overlay .note-item--denom-1000")
    assert not page.is_visible("#tour-demo")
    assert not page.is_visible("#tour-review")
    check_step(page, 5)
    screenshot(page, "05-change")
    page.tap("#tour-review")
    assert page.inner_text("#tour-counter") == "6 / 6"
    assert "3日後" in page.inner_text(".tour-info-card")
    page.tap(".tour-ratings button")
    page.tap(".practice-extra summary")
    page.tap(".practice-extra button:last-child")
    assert page.get_attribute(".practice-extra button:last-child","aria-pressed") == "true"
    page.tap("#tour-more")
    assert page.inner_text("#tour-counter") == "1 / 2"
    assert page.is_visible("#tour-install")
    screenshot(page, "06-install")
    page.tap("#tour-install")
    assert page.is_visible("#wallet-guide") and page.is_visible(".guide-scene")
    page.tap("#guide-skip")
    page.tap("#tour-next")
    assert page.inner_text("#tour-counter") == "2 / 2"
    assert page.is_visible("#tour-next")
    screenshot(page, "07-feedback")
    # Intercept the external form before any request leaves the browser.
    form = page.evaluate("getFeedbackUrl()")
    assert page.get_attribute("#tour-feedback", "href") == form
    page.context.route(form, lambda route: route.fulfill(status=200, body="Mock form", content_type="text/html"))
    with page.expect_popup() as popup:
        page.tap("#tour-feedback")
    popup.value.wait_for_load_state()
    assert popup.value.url == form and popup.value.inner_text("body") == "Mock form"
    popup.value.close()
    assert page.inner_text("#tour-counter") == "2 / 2"
    page.tap("#tour-next")
    assert page.inner_text(".tour-info h1") == "準備完了！"
    screenshot(page, "08-finish")
    page.tap("#tour-guide")
    assert page.is_visible("#wallet-guide")
    page.tap("#guide-skip")
    page.tap("#tour-demo")
    clean(page)
    assert page.evaluate(f"demoMode && {balance} === 650 && appData.transactions.length === 1")
    assert page.evaluate("appData.transactions[0].categoryId === 'fun'")
    screenshot(page, "09-demo")
    page.tap("#spend-btn")
    page.fill("#spend-amount-input", "100")
    page.tap("[data-cat=essential]")
    page.tap("#spend-submit-btn")
    wait(page, f"{balance} === 550")
    page.tap(".wallet-demo-banner button")
    empty_home(page)
    assert page.evaluate("permissionCalls === 0 && saveEvents === 0")
    print("PASS first visit, guide, full-width correction, duplicate submit, bill, coins, demo exit")


def empty_home(page):
    assert page.is_visible(".home-page") and not page.locator("dialog[open], #setup-form").count()
    assert page.inner_text("#balance-amount") == "0 円"
    assert page.is_visible("#open-add-funds.btn--primary") and page.is_visible("#spend-btn.btn--outline")
    assert page.evaluate("!appData.periods.length && !appData.transactions.length && calcBalance(appData) === 0")
    assert page.evaluate(storage) == {"visualWallet.guide.seen": "1"}


def interruptions(page):
    page.reload()
    for n in range(1, 6):
        advance(page, n)
        page.tap("#tour-skip")
        clean(page)
        empty_home(page)
        advance(page, n)
        page.reload()
        clean(page)
        empty_home(page)
    page.context.set_offline(True)
    page.reload()
    page.emulate_media(reduced_motion="reduce")
    advance(page)
    assert not page.locator(".wallet-overlay").count()
    assert page.evaluate("document.querySelector('.tour-result').getAnimations({subtree:true}).length") == 0
    page.tap("#tour-review")
    assert page.inner_text("#tour-counter") == "6 / 6"
    page.tap("#tour-more")
    page.tap("#tour-skip")
    assert page.inner_text("#tour-counter") == "2 / 2"
    page.tap("#tour-skip")
    page.tap("#tour-own")
    clean(page)
    empty_home(page)
    page.tap(".guide-launch")
    page.tap("#help-guide")
    wait(page, "document.querySelector('#guide-image').naturalWidth === 390")
    page.tap("#guide-skip")
    page.context.set_offline(False)
    print("PASS home replay, skip + reload at each step, optional tips, offline, reduced motion")


def fund(page, amount):
    page.fill("#add-funds-input", amount)
    page.evaluate("""() => {
        const f = document.querySelector('#add-funds-form');
        f.requestSubmit();
        f.requestSubmit();
    }""")
    page.wait_for_selector("#add-funds-dialog[open]", state="detached")


def home(page, url):
    page.goto(url)
    page.tap("#welcome-own")
    empty_home(page)
    screenshot(page, "home")
    page.tap("#review-tab")
    assert page.is_visible(".review-empty")
    page.tap("#settings-tab")
    assert page.is_visible("#settings-tutorial")
    page.tap("#home-tab")
    page.tap(".guide-launch")
    screenshot(page, "help")
    page.tap("#help-close")
    clean(page)
    page.tap(".guide-launch")
    page.tap("#help-guide")
    assert page.locator("dialog[open]").count() == 1
    for width in (390, 352, 540):
        wait(page, f"document.querySelector('#guide-image').naturalWidth === {width}")
        page.tap("#guide-next")
    page.tap("#guide-skip")
    clean(page)
    page.tap("#spend-btn")
    assert page.input_value("#add-funds-input") == ""
    screenshot(page, "funds")
    for invalid in ["", "０", "-1", "12.5", "1,000,000"]:
        page.fill("#add-funds-input", invalid)
        page.tap("#confirm-add-funds")
        page.wait_for_selector("#add-funds-error")
        assert page.evaluate("!getCurrentPeriod(appData)")
    page.tap("#cancel-add-funds")
    empty_home(page)
    page.reload()
    empty_home(page)
    page.tap("#open-add-funds")
    fund(page, "１，０００")
    assert page.is_visible("#spend-btn.btn--primary") and page.is_visible("#open-add-funds.btn--outline")
    assert page.evaluate("appData.periods.length === 1 && calcBalance(appData) === 1000")
    screenshot(page, "funded")
    page.tap("#spend-btn")
    page.fill("#spend-amount-input", "1000")
    page.tap("[data-cat=fun]")
    page.tap("#spend-submit-btn")
    wait(page, "appData.transactions.length === 1")
    page.reload()
    assert page.inner_text("#balance-amount") == "0 円"
    assert "使い切りました" in page.inner_text(".balance-card")
    assert page.is_disabled("#spend-btn") and page.is_visible("#open-add-funds.btn--outline")
    screenshot(page, "spent")
    page.tap("#open-add-funds")
    fund(page, "１２３")
    assert page.evaluate("getCurrentPeriod(appData).added === 123 && calcBalance(appData) === 123")
    print("PASS empty review + settings, home help, guide images, cancel, validation, duplicate, spent vs new")


def rollover(page, url):
    page.clock.set_fixed_time("2026-01-30T14:59:00Z")
    page.goto(url)
    page.tap("#welcome-own")
    page.tap("#open-add-funds")
    fund(page, "1000")
    page.tap("#spend-btn")
    page.fill("#spend-amount-input", "300")
    page.tap("[data-cat=fun]")
    page.tap("#spend-submit-btn")
    wait(page, "appData.transactions.length === 1")
    assert page.evaluate("saveReview(appData, appData.transactions[0].id, 3).ok")
    original = page.evaluate("localStorage.getItem(STORAGE_KEY)")
    for month, mode, carry in [(2, "full", 700), (4, "partial", 400), (8, "none", 0)]:
        page.clock.set_fixed_time(f"2026-0{month}-01T00:01:00Z")
        page.evaluate("refreshWalletMonth()")
        assert page.is_visible(".home-page") and "700円" in page.inner_text(".wallet-carry-hint")
        assert page.evaluate("localStorage.getItem(STORAGE_KEY)") == original
        page.tap("#open-add-funds")
        page.fill("#add-funds-input", "500")
        page.tap("#confirm-add-funds")
        page.wait_for_selector("#add-funds-error")
        page.check(f'[name="carryover"][value="{mode}"]')
        if mode == "partial":
            page.fill("#carryover-amount", "701")
            page.tap("#confirm-add-funds")
            page.wait_for_selector("#add-funds-error")
            page.fill("#carryover-amount", "４００")
            assert not page.is_visible("#add-funds-error")
            screenshot(page, "carry")
        fund(page, "500")
        page.reload()
        assert page.evaluate(f"appData.periods.length === 2 && {balance} === {500 + carry}")
        assert page.evaluate("appData.transactions") == json.loads(original)["transactions"]
        page.tap("#open-add-funds")
        assert not page.locator("[name=carryover]").count()
        fund(page, "100")
        assert page.evaluate(f"{balance} === {600 + carry}")
        page.evaluate("value => localStorage.setItem(STORAGE_KEY,value)", original)
        page.clock.set_fixed_time("2026-01-31T14:59:00Z")
        page.reload()
    print("PASS month switch, missing months, full/partial/none, validation, single carry, history")


def layouts(page, url):
    page.goto(url)
    for width, height in [(320, 568), (360, 800), (768, 1024), (1280, 800)]:
        page.set_viewport_size(dict(width=width, height=height))
        page.evaluate("""() => {
          const root = document.documentElement.style;
          root.fontSize = '20px';
          root.setProperty('--wallet-safe-top','48px');
          root.setProperty('--wallet-safe-bottom','24px');
        }""")
        advance(page, 2)
        assert page.locator("#tour-skip").bounding_box()["y"] >= 48
        page.tap("#spend-amount-input")
        page.set_viewport_size(dict(width=width, height=390))
        check_step(page, 2)
        page.set_viewport_size(dict(width=height, height=width))
        check_step(page, 2)
        page.tap("#tour-fill")
        check_step(page, 3)
        page.set_viewport_size(dict(width=width, height=height))
        check_step(page, 3)
        page.tap("[data-cat=fun]")
        check_step(page, 4)
        page.tap("#spend-submit-btn")
        check_step(page, 5)
        page.tap("#tour-skip")
    print("PASS 320/360/768/1280 widths, resize with input focused, safe insets, rotation, 125% font")


def existing(page, url):
    page.add_init_script(support["MOCK_PUSH"])
    page.goto(url)
    wait(page, "navigator.serviceWorker.controller != null")
    assert page.evaluate("""() => {
      const data = createDefaultData(), now = new Date(), p = ensurePeriod(data, now, 5000);
      data.settings.reduceMotion = true;
      Object.assign(data.categories.find(c => c.id === 'fun'), {name:'自分の趣味', hidden:true});
      const tx = createTransaction(p.id, 100, 'fun', 'saved', now);
      tx.satisfaction = {status:'answered', value:2, answeredAt:now.toISOString(), needsReview:false};
      data.transactions.push(tx, createTransaction(p.id, 200, 'essential', 'pending', now));
      storePushPreferences({enabled:true, time:'20:00', token:'b'.repeat(64), removePending:false});
      return saveData(data).ok;
    }""")
    page.reload()
    assert page.is_visible("#spend-btn")
    page.tap("#settings-tab")
    assert page.inner_text(".guide-settings .guide-launch") == "使い方を見る"
    page.tap("#notification-settings summary")
    page.tap("#wallet-alarm-test")
    wait(page, "pushReport?.test?.status === 'scheduled' && pushReport.days.length === 1 && !pushSync")
    original = page.evaluate(storage)
    for exit_button in ["#tour-skip", "#tour-own", "#tour-demo"]:
        page.tap("#settings-tutorial")
        page.tap("#spend-btn")
        page.tap("#tour-fill")
        assert page.inner_text(".tour-target") == "楽しみ"
        page.evaluate("async () => { window.dispatchEvent(new Event('focus')); await syncWalletPush(); }")
        page.tap("[data-cat=fun]")
        page.tap("#spend-submit-btn")
        assert page.is_visible(".tour-still")
        if exit_button != "#tour-skip":
            page.tap("#tour-finish")
            assert page.inner_text("#tour-own") == "自分の財布を使う"
        assert page.evaluate(f"{balance} === 4700")
        page.tap(exit_button)
        if exit_button == "#tour-demo":
            assert page.evaluate(f"{balance} === 650")
            page.tap(".wallet-demo-banner button")
        clean(page)
        assert page.evaluate(f"!demoMode && {balance} === 4700")
        assert page.evaluate(storage) == original
        if exit_button == "#tour-demo":
            page.tap("#settings-tab")
        else:
            assert page.is_visible(".wallet-settings")
    page.tap("#settings-tutorial")
    page.tap("#spend-btn")
    page.reload()
    wait(page, "pushReport?.days.length === 1 && !pushSync")
    assert page.evaluate(f"{balance} === 4700 && !walletTour.active")
    after = page.evaluate(storage)
    # A normal startup refreshes only the server's synchronization timestamp.
    for snapshot in (original, after):
        report = json.loads(snapshot["mock-report"])
        del report["syncedAt"]
        snapshot["mock-report"] = report
    assert original == after
    print("PASS replay, hidden category, answered history, storage, mock subscription + reservations, reload")


def apple_guidance(page, url):
    # Device detection only. This is Chromium, not a real iPhone or iPad.
    page.emulate_media(reduced_motion="reduce")
    for device, width, toolbar in [("iPhone",390,"下部"), ("iPad",768,"上部")]:
        page.set_viewport_size({"width": width, "height": 844})
        page.goto(url)
        page.evaluate("name => Object.defineProperty(navigator, 'userAgent', {value:name})", device)
        advance(page)
        page.tap("#tour-review")
        assert page.inner_text("#tour-counter") == "6 / 6"
        page.tap("#tour-more")
        assert page.is_visible(".guide-share-icon")
        assert "表示を増やす" in page.inner_text(".tour-info-card")
        assert "右上" in page.inner_text(".tour-info-card")
        screenshot(page, "install-" + device)
        page.tap("#tour-install")
        assert toolbar in page.inner_text("#guide-description")
        page.tap("#guide-skip")
        page.tap("#tour-skip")
        page.tap("#tour-next")
        page.tap("#tour-own")
        empty_home(page)
        assert page.evaluate("permissionCalls === 0")
    print("PASS simulated iPhone and iPad instructions and optional exits")


def standalone(page, url):
    page.add_init_script("""Object.defineProperty(navigator,'standalone',{value:true});
        Object.defineProperty(Notification,'permission',{get: () => 'default'});""")
    page.goto(url)
    assert page.is_visible("#guide-later-push"), page.evaluate("[walletStandalone(),walletPushBlock()]")
    page.tap("#guide-later-push")
    page.wait_for_selector("#welcome-try")
    advance(page)
    page.tap("#tour-review")
    assert page.inner_text("#tour-counter") == "6 / 6"
    page.tap("#tour-more")
    assert page.inner_text("#tour-counter") == "1 / 1" and page.is_visible("#tour-feedback")
    page.tap("#tour-next")
    page.tap("#tour-own")
    page.reload()
    assert not page.locator("dialog[open]").count()
    assert page.evaluate("permissionCalls === 0")
    print("PASS simulated standalone first-launch choice and no permission prompt in tutorial")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as tmp, sync_playwright() as pw:
        support["prepare_site"](Path(tmp))
        with ThreadingHTTPServer(("127.0.0.1", 0), support["Handler"]) as server:
            server.site = Path(tmp)
            threading.Thread(target=server.serve_forever, daemon=True).start()
            browser = pw.chromium.launch(executable_path=shutil.which("chromium"), headless=True)
            try:
                for scenario in [home, rollover, fresh, layouts, existing, standalone, apple_guidance]:
                    page = browser.new_page(viewport={"width":390, "height":844}, is_mobile=True,
                                            has_touch=True, timezone_id="Asia/Tokyo")
                    errors = []
                    page.on("pageerror", lambda error: errors.append(str(error)))
                    page.add_init_script("""window.permissionCalls = window.saveEvents = 0;
                      Notification.requestPermission = async () => { permissionCalls++; return 'denied'; };
                      document.addEventListener('wallet-data-saved', () => saveEvents++);""")
                    page.set_default_timeout(5000)
                    scenario(page, f"http://127.0.0.1:{server.server_port}/")
                    if scenario == fresh:
                        interruptions(page)
                    assert not errors, errors
                    page.context.close()
            finally:
                browser.close()
                server.shutdown()
