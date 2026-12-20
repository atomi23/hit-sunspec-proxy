#!/usr/bin/env python3
"""Test History responses and chart interactions (requires Playwright and Google Chrome)."""
import argparse
from math import cos
from pathlib import Path
from shutil import which
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import expect, sync_playwright


WEB = Path(__file__).resolve().parents[1] / "web"


def bar(key, pv):
    return dict(k=key, pv=pv, house=pv / 2, imp=2, exp=3, chg=4, dis=5)


def test_energy_after_day_failure(page, history_html, screenshot):
    day = dict(valid=True, end=1793448000, step=300, pv=[900, 1200],
               grid=[200, -100], house=[1100, 1000], bat=[0, -100])
    bars = dict(unit="day", bars=[bar(f"2026-10-{d:02d}", 6.5 + d / 2)
                                for d in range(16, 31)], since=20261016)
    day_requests = bars_requests = 0
    errors = []

    def route_request(route):
        nonlocal day_requests, bars_requests
        path = urlsplit(route.request.url).path
        if path == "/history":
            route.fulfill(path=history_html)
        elif path in ("/a.css", "/b.js"):
            route.fulfill(path=WEB / path[1:])
        elif path == "/api/status":
            route.fulfill(json={"uiLang": "en"})
        elif path == "/api/history/day":
            day_requests += 1
            if day_requests == 1:
                route.abort("connectionreset")
            else:
                route.fulfill(json=day)
        elif path == "/api/history/bars":
            bars_requests += 1
            route.fulfill(json=bars)
        else:
            route.abort()

    page.clock.install()
    page.on("pageerror", errors.append)
    page.route("http://127.0.0.1:8765/**", route_request)
    with page.expect_event("requestfailed", lambda req: req.url.endswith("/api/history/day")):
        page.goto("http://127.0.0.1:8765/history")

    produced = page.locator("#kpis b").first
    try:
        expect(produced).to_have_text("21.5 kWh", timeout=2000)
        expect(page.locator("#cb rect")).to_have_count(90)
        expect(page.locator("#c24 text")).to_have_text("Could not load the last 24 hours.")
    finally:
        print(f"After interrupted /day: {bars_requests} /bars requests")
        if screenshot:
            page.screenshot(path=screenshot, full_page=True)
    assert day_requests == bars_requests == 1
    assert not errors, errors
    print("PASS: energy renders 21.5 kWh after the initial /day request is interrupted.")

    page.clock.fast_forward(60_000)
    expect(page.locator("#c24 path.ln")).to_have_count(6)
    assert day_requests == 2
    assert not errors, errors
    print("PASS: the 24-hour power chart recovers on the next refresh.")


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


def open_charts(page, history_html, lang, power, rows):
    data = {
        "/api/status": dict(uiLang=lang, uiTheme="mint"),
        "/api/history/day": power,
        "/api/history/bars": dict(unit="day", bars=rows, since=20261001),
    }

    def route_request(route):
        path = urlsplit(route.request.url).path
        if path == "/history":
            route.fulfill(path=history_html)
        elif path in ("/a.css", "/b.js"):
            route.fulfill(path=WEB / path[1:])
        elif path in data:
            route.fulfill(json=data[path])
        else:
            route.abort()

    page.clock.install()
    page.route("http://127.0.0.1:8765/**", route_request)
    page.goto("http://127.0.0.1:8765/history")
    expect(page.locator("#cb rect")).to_have_count(len(rows) * 6)
    page.clock.fast_forward(200)


def test_axis_labels(page, history_html, lang, peak, energy, digits):
    watts = [0, peak // 2, peak, peak // 4, 0]
    power = dict(valid=True, end=1793448000, step=21600, pv=watts,
                 grid=[0] * 5, house=watts, bat=[0] * 5)
    rows = [dict(k="2026-10-01", pv=0, house=0, imp=energy, exp=0, chg=0, dis=0)]
    open_charts(page, history_html, lang, power, rows)
    power_ticks = page.locator('#c24 text[text-anchor="end"]').all_text_contents()
    energy_ticks = page.locator('#cby text[text-anchor="end"]').all_text_contents()
    print(f"{lang}: {power_ticks}, {energy_ticks} kWh")

    def labels(limit, unit):
        values = [f"{limit * i / 5:,.{digits}f}{unit}" for i in range(6)]
        return [v.translate(str.maketrans(".,", ",.")) for v in values] if lang == "de" else values

    assert power_ticks == labels(peak / 1000, " kW")
    assert energy_ticks == labels(energy, "")


def open_energy_chart(page, history_html):
    rows = [dict(k=f"2026-10-{day:02d}", pv=round(16.5 + 8 * cos(day * 0.8), 1),
                 house=round(10 + 3 * cos(day * 1.1), 1), imp=3.7, exp=5.6,
                 chg=5.1, dis=4.9) for day in range(1, 32)]
    open_charts(page, history_html, "en", dict(valid=False), rows)
    return f"31.10. · Produced {rows[-1]['pv']:.1f} kWh"


def test_energy_hover(page, history_html):
    value = open_energy_chart(page, history_html)
    production = page.locator("#cb rect").nth(-6)
    production.hover()
    expect(page.locator("#cb rect:hover title")).to_have_text(value)
    expect(page.locator("#barTip:visible")).to_have_count(0)
    print(f"PASS: desktop hover retains the native title ({value}).")


def test_energy_tap(page, history_html, screenshot):
    value = open_energy_chart(page, history_html)
    page.locator(".bars").evaluate("el => el.scrollIntoView({block: 'start'})")
    rects = page.locator("#cb rect")
    tip = page.locator("#barTip")
    rects.nth(-6).tap()
    if screenshot:
        page.screenshot(path=screenshot)
    expect(tip).to_be_visible(timeout=1500)
    expect(tip).to_have_text(value)
    bounds = tip.bounding_box()
    assert bounds["x"] >= 0 and bounds["x"] + bounds["width"] <= page.viewport_size["width"]
    assert bounds["y"] >= 0 and bounds["y"] + bounds["height"] <= page.viewport_size["height"]
    print(f"PASS: phone tap shows the full tooltip ({value}).")

    rects.last.tap()
    expect(tip).to_have_text("31.10. · Battery discharge 4.9 kWh")
    page.get_by_role("heading", name="Energy", exact=True).tap()
    expect(tip).to_be_hidden()
    print("PASS: another bar switches the tooltip and an outside tap dismisses it.")

    rects.nth(-6).tap()
    expect(tip).to_be_visible()
    scroller = page.locator("#cbw")
    scroll_before = scroller.evaluate("el => el.scrollLeft")
    bar = rects.nth(-30).bounding_box()
    x, y = bar["x"] + bar["width"] / 2, bar["y"] + bar["height"] / 2
    cdp = page.context.new_cdp_session(page)
    cdp.send("Input.dispatchTouchEvent", dict(type="touchStart", touchPoints=[dict(x=x, y=y)]))
    for offset in range(15, 151, 15):
        cdp.send("Input.dispatchTouchEvent", dict(type="touchMove", touchPoints=[dict(x=x + offset, y=y)]))
    cdp.send("Input.dispatchTouchEvent", dict(type="touchEnd", touchPoints=[]))
    page.wait_for_function("before => document.querySelector('#cbw').scrollLeft < before", arg=scroll_before)
    expect(tip).to_be_hidden()
    print("PASS: swiping from a bar scrolls the chart and leaves no tooltip.")


def test_energy_zoom(page, history_html):
    open_energy_chart(page, history_html)
    page.locator(".bars").evaluate("el => el.scrollIntoView({block: 'start'})")
    cdp = page.context.new_cdp_session(page)
    cdp.send("Emulation.setPageScaleFactor", {"pageScaleFactor": 1.9})
    bar = page.locator("#cb rect").nth(-24).bounding_box()
    page.touchscreen.tap(bar["x"] + bar["width"] / 2, bar["y"] + 8)
    tip = page.locator("#barTip")
    expect(tip).to_be_visible()
    expect(tip).to_have_text("28.10. · Produced 9.2 kWh")
    bounds = tip.evaluate("""el => {
      const {left, right, top, bottom} = el.getBoundingClientRect();
      const {offsetLeft, offsetTop, width, height} = window.visualViewport;
      return [left - offsetLeft, offsetLeft + width - right,
              top - offsetTop, offsetTop + height - bottom];
    }""")
    assert min(bounds) >= 0, f"tooltip overflows the visual viewport: {bounds}"
    print("PASS: after zooming, the whole tooltip stays in the visible viewport.")


def test_active_tab_autorefresh(page, history_html):
    state = {
        "day": 10,
        "month": 120,
        "year": 900,
        "total": 2500,
        "hold_unit": None,
        "fail_next": False,
    }
    pending = []

    def payload(unit):
        if unit == "day":
            bars = [bar(f"2026-10-{day:02d}", state["day"]) for day in range(1, 32)]
        elif unit == "month":
            bars = [bar("2026-09", 350), bar("2026-10", state["month"])]
        elif unit == "year":
            bars = [bar("2025", 800), bar("2026", state["year"])]
        else:
            raise AssertionError(f"unexpected unit: {unit}")
        return dict(
            unit=unit,
            bars=bars,
            total=dict(pv=state["total"], imp=100, exp=200),
            since=20250101,
        )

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
            if state["fail_next"]:
                state["fail_next"] = False
                route.fulfill(status=500, body="busy")
                return
            data = payload(unit)
            if state["hold_unit"] == unit:
                pending.append((route, data))
            else:
                route.fulfill(json=data)
        else:
            route.abort()

    page.clock.install()
    page.route("http://127.0.0.1:8765/**", route_request)
    page.add_init_script("""\
        window.barReplies = 0;
        const fetchOriginal = window.fetch;
        window.fetch = async (...args) => {
            const response = await fetchOriginal(...args);
            if (response.url.includes('/api/history/bars?') && response.ok) {
                const json = response.json.bind(response);
                response.json = async () => {
                    const data = await json();
                    setTimeout(() => window.barReplies++, 0);
                    return data;
                };
            }
            return response;
        };
    """)
    page.goto("http://127.0.0.1:8765/history")

    produced = page.locator("#kpis b").first
    rects = page.locator("#cb rect")
    expect(produced).to_have_text("10.0 kWh")

    state["day"] = 18
    with page.expect_request("**/api/history/bars?unit=day&n=31"):
        page.clock.fast_forward(60_000)
    expect(produced).to_have_text("18.0 kWh")

    for label, key, expected_url, initial, updated in [
        ("Months", "month", "**/api/history/bars?unit=month&n=24", 120, 128),
        ("Years", "year", "**/api/history/bars?unit=year&n=40", 900, 908),
        ("Total", "total", "**/api/history/bars?unit=day&n=40", 2500, 2508),
    ]:
        page.get_by_role("button", name=label, exact=True).click()
        expect(produced).to_have_text(f"{initial:,.1f} kWh")
        state[key] = updated
        with page.expect_request(expected_url, timeout=2000):
            page.clock.fast_forward(60_000)
        expect(produced).to_have_text(f"{updated:,.1f} kWh")
    print("PASS: Days, Months, Years and Total each auto-refresh on the 60 s timer.")

    def wait_pending(expected):
        for _ in range(50):
            if len(pending) >= expected:
                return
            page.evaluate("0")
        assert len(pending) == expected, f"expected {expected} pending request(s), got {len(pending)}"

    # Single-flight: keep current chart visible while pending and avoid overlapping ticks.
    page.get_by_role("button", name="Months", exact=True).click()
    expect(produced).to_have_text("128.0 kWh")
    state["month"] = 135
    state["hold_unit"] = "month"
    with page.expect_request("**/api/history/bars?unit=month&n=24"):
        page.clock.fast_forward(60_000)
    wait_pending(1)
    assert len(pending) == 1
    expect(produced).to_have_text("128.0 kWh")
    assert rects.count() == 12
    page.clock.fast_forward(60_000)
    page.evaluate("0")
    assert len(pending) == 1, f"expected single-flight auto-refresh, got {len(pending)} pending"
    route, data = pending.pop()
    route.fulfill(json=data)
    expect(produced).to_have_text("135.0 kWh")

    # Stale-response guard: late Months auto-refresh cannot overwrite Years.
    state["month"] = 140
    with page.expect_request("**/api/history/bars?unit=month&n=24"):
        page.clock.fast_forward(60_000)
    wait_pending(1)
    assert len(pending) == 1
    state["hold_unit"] = None
    page.get_by_role("button", name="Years", exact=True).click()
    expect(produced).to_have_text("908.0 kWh")
    route, data = pending.pop()
    replies = page.evaluate("window.barReplies")
    route.fulfill(json=data)
    page.wait_for_function("previous => window.barReplies > previous", arg=replies)
    assert page.locator("#tabs .on").inner_text() == "Years"
    expect(produced).to_have_text("908.0 kWh")

    # Failed auto-refresh preserves existing chart and recovers on the next tick.
    state["fail_next"] = True
    state["year"] = 916
    with page.expect_response("**/api/history/bars?unit=year&n=40") as resp_info:
        page.clock.fast_forward(60_000)
    assert resp_info.value.status == 500
    page.evaluate("0")
    expect(produced).to_have_text("908.0 kWh")
    with page.expect_request("**/api/history/bars?unit=year&n=40"):
        page.clock.fast_forward(60_000)
    expect(produced).to_have_text("916.0 kWh")
    print("PASS: single-flight, stale-response guard and error recovery work on non-Days tabs.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--history-html", type=Path, default=WEB / "history.html")
    parser.add_argument("--screenshot", type=Path)
    parser.add_argument("--tap-screenshot", type=Path)
    parser.add_argument("--day-failure-screenshot", type=Path)
    args = parser.parse_args()
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=which("google-chrome"), channel="chrome",
                                             ignore_default_args=["--hide-scrollbars"])
        for lang in ("de", "en"):
            for case in ((100, 0.1, 2), (1000, 1, 1), (10000, 10000, 0)):
                chart = browser.new_page(viewport={"width": 1200, "height": 1000})
                test_axis_labels(chart, args.history_html, lang, *case)
                chart.close()
        recovery_page = browser.new_page(viewport={"width": 1200, "height": 1000})
        test_energy_after_day_failure(recovery_page, args.history_html, args.day_failure_screenshot)
        recovery_page.close()
        page = browser.new_page(viewport={"width": 1440, "height": 1000})
        test_history(page, args.history_html, args.screenshot)
        refresh_page = browser.new_page(viewport={"width": 1440, "height": 1000})
        test_active_tab_autorefresh(refresh_page, args.history_html)
        desktop = browser.new_page(viewport={"width": 1440, "height": 1000})
        test_energy_hover(desktop, args.history_html)
        phone = browser.new_page(viewport={"width": 390, "height": 720}, is_mobile=True, has_touch=True)
        test_energy_tap(phone, args.history_html, args.tap_screenshot)
        zoomed = browser.new_page(viewport={"width": 390, "height": 720}, is_mobile=True, has_touch=True)
        test_energy_zoom(zoomed, args.history_html)
