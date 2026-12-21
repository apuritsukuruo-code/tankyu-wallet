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
    assert page.inner_text("#tour-counter") == f"{number} / 5"
    assert page.evaluate("document.querySelector('#tour-progress').value") == number
    assert not page.locator("dialog[open]").count()
    if number == 5:
        assert page.text_content(".tour-after").replace(" ", "") == "650円"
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
        page.tap(selector)
        check_step(page, n)


def clean(page):
    assert page.evaluate("""!walletTour.active && !document.querySelector('.tour, #tour-tip, .tour-active')
        && !document.querySelector('#app').style.height && getComputedStyle(document.body).overflow !== 'hidden'""")


def fresh(page, url):
    page.goto(url)
    wait(page, "navigator.serviceWorker.controller != null")
    assert page.is_visible("#welcome-try") and not page.locator("dialog[open]").count()
    screenshot(page, "00-welcome")
    page.tap("#welcome-guide")
    assert page.is_visible("#wallet-guide")
    page.tap("#guide-skip")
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
    page.wait_for_timeout(1350)
    check_step(page, 5)
    screenshot(page, "05-change")
    page.tap("#tour-guide")
    assert page.is_visible("#wallet-guide")
    page.tap("#guide-skip")
    page.tap("#tour-demo")
    clean(page)
    assert page.evaluate(f"demoMode && {balance} === 650 && appData.transactions.length === 1")
    assert page.evaluate("appData.transactions[0].categoryId === 'fun'")
    screenshot(page, "06-demo")
    page.tap("#spend-btn")
    page.fill("#spend-amount-input", "100")
    page.tap("[data-cat=essential]")
    page.tap("#spend-submit-btn")
    wait(page, f"{balance} === 550")
    page.tap(".wallet-demo-banner button")
    assert page.is_visible("#setup-form") and page.evaluate(storage) == {}
    assert page.evaluate("permissionCalls === 0 && saveEvents === 0")
    print("PASS first visit, guide, full-width correction, duplicate submit, bill, coins, demo exit")


def interruptions(page):
    page.reload()
    for n in range(1, 6):
        advance(page, n)
        page.tap("#tour-skip")
        clean(page)
        assert page.is_visible("#welcome-try")
        advance(page, n)
        page.reload()
        clean(page)
        assert page.is_visible("#welcome-try") and page.evaluate(storage) == {}
    page.context.set_offline(True)
    page.reload()
    page.emulate_media(reduced_motion="reduce")
    advance(page)
    assert not page.locator(".wallet-overlay").count()
    assert page.evaluate("document.querySelector('.tour-result').getAnimations({subtree:true}).length") == 0
    page.tap("#tour-own")
    clean(page)
    assert page.is_visible("#setup-form") and page.evaluate(storage) == {}
    assert page.input_value("#budget-input") == ""
    screenshot(page, "07-budget")
    page.context.set_offline(False)
    page.reload()
    page.tap("#welcome-own")
    page.fill("#budget-input", "2500")
    page.tap("#setup-submit")
    wait(page, f"appData && {balance} === 2500")
    assert page.evaluate("appData.transactions.length === 0")
    page.get_by_text("ホーム画面に追加する方法", exact=True).tap()
    assert page.is_visible("#wallet-guide")
    page.tap("#guide-skip")
    page.reload()
    assert page.is_visible("#spend-btn") and not page.is_visible("#wallet-welcome")
    print("PASS skip + reload at each step, offline, reduced motion, clean setup, returning launch")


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
        assert page.is_visible(".tour-still") and page.is_visible("#tour-own")
        assert page.inner_text("#tour-own") == "自分の財布に戻る"
        assert page.evaluate(f"{balance} === 4700")
        page.tap(exit_button)
        if exit_button == "#tour-demo":
            assert page.evaluate(f"{balance} === 650")
            page.tap(".wallet-demo-banner button")
        clean(page)
        assert page.evaluate(f"!demoMode && {balance} === 4700")
        assert page.evaluate(storage) == original
        page.tap("#settings-tab")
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


def standalone(page, url):
    page.add_init_script("""Object.defineProperty(navigator,'standalone',{value:true});
        Object.defineProperty(Notification,'permission',{get: () => 'default'});""")
    page.goto(url)
    assert page.is_visible("#guide-later-push"), page.evaluate("[walletStandalone(),walletPushBlock()]")
    page.tap("#guide-later-push")
    page.reload()
    advance(page)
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
                for scenario in [fresh, layouts, existing, standalone]:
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
