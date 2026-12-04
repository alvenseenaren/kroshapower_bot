"""Отладка: показать, как сайт ДТЭК хранит графики по линиям. Ничего не отправляет боту."""
import asyncio, json, os
from datetime import datetime
from zoneinfo import ZoneInfo

URL = os.environ.get("DTEK_URL", "https://www.dtek-oem.com.ua/ua/shutdowns")
TZ = ZoneInfo("Europe/Kyiv")


def short(v, n=400):
    s = json.dumps(v, ensure_ascii=False)
    return s if len(s) <= n else s[:n] + f"... ({len(s)} символов)"


async def main():
    from playwright.async_api import async_playwright
    async with async_playwright() as p:
        b = await p.chromium.launch(headless=True)
        ctx = await b.new_context(locale="uk-UA", timezone_id="Europe/Kyiv", user_agent=(
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
            "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"))
        page = await ctx.new_page()
        await page.goto(URL, wait_until="domcontentloaded", timeout=60_000)
        ds = None
        for _ in range(30):
            try:
                ds = await page.evaluate("""() => {
                    const d = window.DisconSchedule; if (!d) return null;
                    const r = {};
                    for (const k of Object.keys(d)) {
                        try { r[k] = typeof d[k] === 'function' ? 'function' : JSON.parse(JSON.stringify(d[k])); }
                        catch (e) { r[k] = 'не читается: ' + e; }
                    }
                    return r;
                }""")
            except Exception:
                ds = None
            if ds and ds.get("fact"):
                break
            await asyncio.sleep(1.5)
        if not ds or not ds.get("fact"):
            print("window.DisconSchedule:", short(ds, 300))
            import re
            html = await page.content()
            print("Длина HTML:", len(html))
            for m in re.finditer(r"DisconSchedule\.(\w+)\s*=\s*", html):
                try:
                    v = json.JSONDecoder().raw_decode(html, m.end())[0]
                except Exception:
                    v = html[m.end():m.end() + 300]
                ds = ds or {}
                ds[m.group(1)] = v
                print("Найдено в HTML: DisconSchedule." + m.group(1))
            for m in re.finditer(r"(?i)(лінія|line)", html):
                ctx_ = html[max(0, m.start()-150):m.end()+150].replace("\n", " ")
                print("  ...", ctx_)
            if not ds:
                return
        print("=== Ключи DisconSchedule:", list(ds.keys()))
        for k, v in ds.items():
            if k != "fact":
                print(f"--- {k}: {short(v, 600)}")
        fact = ds["fact"]
        print("=== Ключи fact:", list(fact.keys()), "update:", fact.get("update"), "today:", fact.get("today"))
        for k, v in fact.items():
            if k != "data":
                print(f"--- fact.{k}: {short(v, 600)}")
        for ts, groups in (fact.get("data") or {}).items():
            day = datetime.fromtimestamp(int(ts), TZ).date() if str(ts).isdigit() else ts
            keys = list(groups.keys()) if isinstance(groups, dict) else type(groups).__name__
            print(f"\n=== День {day} ({ts}): ключи {keys}")
            if isinstance(groups, dict):
                for g, hours in groups.items():
                    H = {"yes": "11", "no": "00", "first": "01", "second": "10", "maybe": "??", "mfirst": "?1", "msecond": "1?"}
                    row = "".join(H.get(str(hours.get(str(h))), "x") for h in range(1, 25)) if isinstance(hours, dict) else short(hours)
                    print(f"  {g:8} {row}")
        # Всё, где упоминаются линии, в других глобальных объектах
        names = await page.evaluate("() => Object.keys(window).filter(k => /discon|line|schedule|liniya|graph/i.test(k))")
        print("\n=== Глобальные переменные:", names)
        for n in names:
            if n == "DisconSchedule":
                continue
            try:
                v = await page.evaluate(f"() => JSON.parse(JSON.stringify(window[{json.dumps(n)}]))")
                print(f"--- window.{n}: {short(v, 1500)}")
            except Exception as e:
                print(f"--- window.{n}: не читается ({e})")
        html = await page.content()
        import re
        for m in re.finditer(r"(?i)(line|лін)", html):
            pass
        print("\n=== Скрипты с 'line'/'Лінія':")
        for m in re.finditer(r"<script[^>]*>(.*?)</script>", html, re.S):
            s = m.group(1)
            if re.search(r"(?i)лінія|\"line|lines|line_", s):
                print(s[:1500].replace("\n", " "), "\n---")
        await b.close()

asyncio.run(main())
