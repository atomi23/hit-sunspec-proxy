#!/usr/bin/env python3
"""Replay out-of-order history responses (requires Playwright and Google Chrome)."""
import argparse
from pathlib import Path
from shutil import which
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import expect, sync_playwright


WEB = Path(__file__).resolve().parents[1] / "web"


def bar(key, pv):
    return dict(k=key, pv=pv, house=pv / 2, imp=2, exp=3, chg=4, dis=5)


def test_history(page, history_html, screenshot):
    rows = {
        "day": [bar(f"2026-10-{day:02d}", 10) for day in range(1, 32)],
        "month": [bar("2026-09", 350), bar("2026-10", 420)],
    }
    pending = []
    hold_day = False

    def route_request(route):
        url = urlsplit(route.request.url)
        if url.path == "/history":
            route.fulfill(path=history_html)
        elif url.path in ("/a.css", "/b.js"):
            route.fulfill(path=WEB / url.path[1:])
        elif url.path == "/api/status":
            route.fulfill(json={"uiLang": "en"})
        elif url.path == "/api/history/day":
            route.fulfill(json={"valid": False})
        elif url.path == "/api/history/bars":
            unit = parse_qs(url.query)["unit"][0]
            data = dict(unit=unit, bars=rows[unit], since=20260901)
            if unit == "day" and hold_day:
                pending.append((route, data))
            else:
                route.fulfill(json=data)
        else:
            route.abort()

    page.clock.install()
    page.route("http://127.0.0.1:8765/**", route_request)
    page.add_init_script("""\
        window.dayReplies = 0;
        const fetchOriginal = window.fetch;
        window.fetch = async (...args) => {
            const response = await fetchOriginal(...args);
            if (response.url.includes('/api/history/bars?unit=day&')) {
                const json = response.json.bind(response);
                response.json = async () => {
                    const data = await json();
                    // Signal in the next task, after the app's await continuation.
                    setTimeout(() => window.dayReplies++, 0);
                    return data;
                };
            }
            return response;
        };
    """)
    page.goto("http://127.0.0.1:8765/history")
    days = page.get_by_role("button", name="Days", exact=True)
    months = page.get_by_role("button", name="Months", exact=True)
    produced = page.locator("#kpis b").first
    rects = page.locator("#cb rect")
    expect(produced).to_have_text("10.0 kWh")

    def check_month_after_late_day(image=None):
        months.click()
        expect(produced).to_have_text("420.0 kWh")
        assert len(pending) == 1, f"expected one in-flight Days request, got {len(pending)}"
        route, data = pending.pop()
        replies = page.evaluate("window.dayReplies")
        route.fulfill(json=data)
        page.wait_for_function("previous => window.dayReplies > previous", arg=replies)
        if image:
            page.screenshot(path=image, full_page=True)
        active = page.locator("#tabs .on").inner_text()
        count, kpi = rects.count(), produced.inner_text()
        print(f"After delayed Days response: {active}, {count} bars, Produced {kpi}")
        assert (active, count, kpi) == ("Months", 12, "420.0 kWh")
        expect(rects.nth(6).locator("title")).to_have_text("Oct 26 · Produced 420.0 kWh")

    months.click()
    expect(produced).to_have_text("420.0 kWh")
    hold_day = True
    with page.expect_request("**/api/history/bars?unit=day&n=31"):
        days.click()
    waiting = rects.count(), produced.count()
    check_month_after_late_day(screenshot)
    assert waiting == (0, 0), f"previous tab's bars and KPIs stayed visible: {waiting}"
    print("PASS: Months → Days → Months keeps the month chart and KPIs.")

    hold_day = False
    days.click()
    expect(produced).to_have_text("10.0 kWh")
    hold_day = True
    with page.expect_request("**/api/history/bars?unit=day&n=31"):
        page.clock.fast_forward(60_000)
    check_month_after_late_day()
    print("PASS: a delayed automatic day refresh cannot overwrite Months.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--history-html", type=Path, default=WEB / "history.html")
    parser.add_argument("--screenshot", type=Path)
    args = parser.parse_args()
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=which("google-chrome"), channel="chrome")
        page = browser.new_page(viewport={"width": 1440, "height": 1000})
        test_history(page, args.history_html, args.screenshot)
