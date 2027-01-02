"""Check a real Service Worker upgrade with disposable Chromium profiles and mock push."""
import json
import re
import shutil
import subprocess
import tempfile
import threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
PREVIOUS = {
    "1.9.0": "d99073b999dd692e86820bc1c7cebddc71bbd0c5",
    "1.8.1": "4a70fb2d5e1c9b2cafdde1eb43c3c696e2036993",
    "1.8.0": "aa411232ab1c36df4206baade97be7d0d95ef704",
    "1.5.0": "c0bbed77cf3171b90e48fa98db7bd82f4c139676",
    "1.5.1": "185696126a37e5a723ce8e18cc413d321615bb68",
    "1.5.2": "d03371fa3d6c33adaefe07f08615664563357ff6",
    "1.6.0": "017585bbd6e6cf9eaedcddb8d40c4ef7ffa61b95",
    "1.7.0": "d2e2f6eafefd26681fb4e154576d836f7b838b4c",
}
CURRENT_VERSION = json.loads((ROOT / "releases.json").read_text(encoding="utf-8"))[0]["version"]


def prepare_site(directory, revision=None):
    # Serve only the public app shell, never the working directory or Git metadata.
    def read(name):
        if revision:
            return subprocess.check_output(["git", "show", f"{revision}:{name}"], cwd=ROOT)
        return (ROOT / name).read_bytes()

    worker = read("sw.js")
    shell = worker.decode().split("const shell = [")[1].split("].map")[0]
    for name in ["sw.js", *re.findall(r"'([^']+)'", shell)]:
        path = directory / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(worker if name == "sw.js" else read(name))


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=args[2].site, **kwargs)

    def log_message(self, *args):
        pass

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()


def wait(page, expression):
    # The app CSP blocks eval-based polling.
    for _ in range(100):
        if page.evaluate(expression):
            return
        page.wait_for_timeout(100)
    raise AssertionError(expression)


MOCK_PUSH = """(() => {
  localStorage.setItem('visualWallet.guide.seen', '1');
  localStorage.setItem('visualWallet.guide.standaloneNotifications.v1', '1');
  Object.defineProperty(Notification, 'permission', {get: () => 'granted'});
  const sub = {toJSON: () => ({endpoint: 'https://web.push.apple.com/mock', keys: {}})};
  PushManager.prototype.getSubscription = async () => sub;
  PushManager.prototype.subscribe = async () => { throw Error('unexpected subscription'); };
  const original = window.fetch;
  window.fetch = async (input, init) => {
    const path = new URL(input, location.href);
    if (path.origin === location.origin) return original(input, init);
    if (!path.host.endsWith('workers.dev')) throw Error('external request blocked');
    const report = JSON.parse(localStorage.getItem('mock-report')) || {registered: true, days: []};
    if (init.method === 'PUT') {
      report.days = JSON.parse(init.body).days.map(day => ({...day, status: 'scheduled'}));
      report.syncedAt = Date.now();
    }
    if (path.pathname === '/scheduled-test') report.test = {at: Date.now()+180000, status:'scheduled'};
    report.alarmAt = Math.min(...[...report.days, report.test].filter(Boolean).map(day => day.at));
    localStorage.setItem('mock-report', JSON.stringify(report));
    return Response.json(report);
  };
})();"""


def check(ctx, server, current, standalone, previous_version):
    url = f"http://127.0.0.1:{server.server_port}/"
    ctx.add_init_script(MOCK_PUSH)
    page = ctx.pages[0]
    page.set_default_timeout(12000)
    page.goto(url)
    wait(page, "navigator.serviceWorker.controller != null")
    if standalone:
        cdp = ctx.new_cdp_session(page)
        cdp.send("PWA.install", {"manifestId": url, "installUrlOrBundleUrl": url})
        cdp.send("PWA.openCurrentPageInApp", {"manifestId": url})
        wait(page, "walletStandalone()")
    assert page.evaluate("walletStandalone()") == standalone
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    assert page.evaluate("APP_VERSION") == previous_version
    assert page.evaluate("""() => {
      const data = createDefaultData(), now = new Date(), p = ensurePeriod(data, now, 12345);
      const tx = createTransaction(p.id, 110, 'fun', 'saved', now);
      tx.satisfaction = {status:'answered', value:2, answeredAt:now.toISOString(), needsReview:false};
      data.transactions.push(tx, createTransaction(p.id, 200, 'essential', 'pending', now));
      storePushPreferences({enabled:true, time:'20:00', token:'a'.repeat(64), removePending:false});
      const ok = saveData(data).ok;
      init();
      showSpendScreen();
      return ok;
    }""")
    data = """() => [localStorage.getItem(STORAGE_KEY), localStorage.getItem(walletPushKey),
                     calcBalance(appData, getCurrentPeriod(appData).id)]"""
    before = page.evaluate(data)
    assert before[2] == 12035
    page.fill("#spend-amount-input", "321")
    server.site = current
    page.evaluate("async () => { await (await navigator.serviceWorker.ready).update(); }")
    page.click(".wallet-update-button")
    assert "入力中" in page.inner_text(".wallet-update-status")
    assert page.input_value("#spend-amount-input") == "321"
    page.evaluate("showHomeScreen()")
    with page.expect_navigation(wait_until="domcontentloaded"):
        page.click(".wallet-update-button")
    wait(page, f"APP_VERSION === '{CURRENT_VERSION}' && appData !== null")
    assert page.evaluate(data) == before
    page.evaluate("showSettingsScreen()")
    page.click("#notification-settings summary")
    wait(page, "document.getElementById('wallet-delivery').innerText.includes('予約済み')")
    assert "1件" in page.inner_text("#wallet-delivery")
    page.click("#wallet-alarm-test")
    wait(page, "document.getElementById('wallet-alarm-result').innerText.includes('予約済み')")
    reserved = page.evaluate("pushReport.test.at")
    page.reload()
    page.evaluate("showSettingsScreen()")
    page.click("#notification-settings summary")
    page.click("#wallet-resync")
    wait(page, f"pushReport?.test?.at === {reserved}")
    assert page.evaluate(data) == before
    page.click("#settings-tutorial")
    for selector in ["#spend-btn", "#tour-fill", "[data-cat=fun]", "#spend-submit-btn", "#tour-review", "#tour-more", "#tour-next"]:
        page.click(selector)
    if not standalone:
        page.click("#tour-next")
    page.click("#tour-own")
    assert page.is_visible("#settings-tutorial")
    page.click("#home-tab")
    assert page.evaluate(data) == before
    assert page.evaluate("pushReport.test.at") == reserved
    page.evaluate("saveDecision(appData,appData.transactions[1].id,{value:'forgotten'})")
    wait(page, "pushReport?.days.length === 0")
    assert page.evaluate("pushReport.test.at") == reserved
    page.evaluate("""() => {
      const report = JSON.parse(localStorage.getItem('mock-report'));
      const now = Date.now();
      report.test = { at: now, updated: now, attempts: 1, status: 'failed',
        delivery: { provider: 'apple', httpStatus: 400, reason: 'BadWebPushTopic' } };
      report.last = { at: now, updated: now, attempts: 1, status: 'accepted',
        delivery: { provider: 'apple', httpStatus: 201 } };
      localStorage.setItem('mock-report', JSON.stringify(report));
      showSettingsScreen();
    }""")
    page.click("#notification-settings summary")
    wait(page, "document.getElementById('wallet-alarm-result').innerText.includes('BadWebPushTopic')")
    assert "Apple HTTP 400" in page.inner_text("#wallet-alarm-result")
    assert "配信サービス受理済み（Apple HTTP 201）" in page.inner_text("#wallet-delivery")
    assert not errors, errors
    print("Update passed", previous_version, "to", CURRENT_VERSION, "installed PWA" if standalone else "browser")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as tmp, sync_playwright() as pw:
        old, new = Path(tmp) / "old", Path(tmp) / "new"
        prepare_site(new)
        with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
            threading.Thread(target=server.serve_forever, daemon=True).start()
            try:
                for version, revision in PREVIOUS.items():
                    prepare_site(old, revision)
                    for standalone in [False, True]:
                        server.site = old
                        ctx = pw.chromium.launch_persistent_context(
                            Path(tmp) / version / str(standalone), executable_path=shutil.which("chromium"),
                            headless=True, timezone_id="Asia/Tokyo", args=["--disable-background-networking"],
                        )
                        try:
                            check(ctx, server, new, standalone, version)
                        finally:
                            ctx.close()
            finally:
                server.shutdown()
