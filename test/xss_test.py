"""Scraped text must never become markup or code. Run: python3 test/xss_test.py"""
import json
from pathlib import Path
from playwright.sync_api import sync_playwright

PAGE = (Path(__file__).parent.parent / "index.html").read_text()
APP = "https://app.test/"

# quote-breaking payloads, plus the pre-encoded form that survives naive escaping
LINK = 'https://e.com/"onmouseover="window.pwned=1'
KEY = 'link:https://e.com/"onfocus="window.pwned=1"autofocus="&#39;);window.pwned=1;//'
JOB_URL = 'https://e.com/j?a=1&b="onmouseover="window.pwned=1&#39;);window.pwned=1;//'

ORDER = {
    "id": "o1", "title": "t", "description": "d", "categories": [], "language": "en",
    "client_contact": json.dumps({"link": LINK}), "original_url": JOB_URL,
    "order_sources": [{"original_url": JOB_URL, "source": {"name": '<img src=x onerror="window.pwned=1">', "platform": "web"}}],
}


def serve(route):
    url = route.request.url
    if url == APP:
        return route.fulfill(body=PAGE, content_type="text/html; charset=utf-8")
    if "/rest/v1/orders" in url:
        rows = [ORDER]
    elif "/rest/v1/hidden_clients" in url:
        rows = [{"id": "h1", "contact_key": KEY, "label": "x"}]
    elif "/rest/v1/" in url:
        rows = []
    else:
        return route.fulfill(body="", content_type="application/javascript")
    route.fulfill(json=rows, headers={"access-control-allow-origin": "*"})


with sync_playwright() as p:
    browser = p.chromium.launch(executable_path="/usr/bin/google-chrome" if Path("/usr/bin/google-chrome").exists() else None)
    page = browser.new_page()
    page.route("**/*", serve)
    page.goto(APP)
    page.wait_for_selector("#feed .card")
    page.evaluate("window.opened = []; window.open = u => opened.push(u)")
    failures = []

    def check(name, ok):
        print("ok  " if ok else "FAIL", name)
        if not ok:
            failures.append(name)

    def no_injected_handlers(selector):
        return page.eval_on_selector(selector, """root => [...root.querySelectorAll('*')].every(e =>
            !e.hasAttribute('onmouseover') && !e.hasAttribute('onfocus') && !e.hasAttribute('onerror'))""")

    check("feed: no injected handlers", no_injected_handlers("#feed"))
    page.click("#feed .source-badge")
    check("feed: source badge opens the exact url", page.evaluate("opened.at(-1)") == JOB_URL)

    page.evaluate("openDetail('o1')")
    check("detail: no injected handlers", no_injected_handlers("#detailContent"))
    check("detail: link href is the exact link", page.get_attribute(".contact-row a", "href") == LINK)
    page.click("#detailContent .primary-btn >> nth=0")
    check("detail: main button opens the exact url", page.evaluate("opened.at(-1)") == JOB_URL)

    check("non-http link is not clickable", page.evaluate("""() => {
        ordersCache.o1.client_contact = JSON.stringify({link: 'javascript:window.pwned=1'});
        openDetail('o1');
        return !document.querySelector('.contact-row a[href^="javascript"]');
    }"""))

    page.evaluate("authToken = 'x'; window.unhideClient = (id, k) => { window.gotKey = k }; showView('blacklistView'); loadBlacklistView()")
    page.wait_for_selector("#blacklistContent button")
    check("blacklist: no injected handlers", no_injected_handlers("#blacklistContent"))
    page.click("#blacklistContent button")
    check("blacklist: button passes the exact key", page.evaluate("window.gotKey") == KEY)
    check("no payload executed", page.evaluate("window.pwned") is None)
    browser.close()

raise SystemExit(1 if failures else 0)
