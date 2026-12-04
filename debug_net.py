import asyncio, re
URL = "https://www.dtek-oem.com.ua/ua/shutdowns"
async def main():
    from playwright.async_api import async_playwright
    async with async_playwright() as p:
        b = await p.chromium.launch(headless=True)
        ctx = await b.new_context(locale="uk-UA", timezone_id="Europe/Kyiv", user_agent=(
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"))
        page = await ctx.new_page()
        async def on_resp(r):
            if r.request.resource_type in ("xhr", "fetch"):
                try: body = (await r.text())[:1500]
                except Exception as e: body = f"<{e}>"
                print(f"\n### {r.request.method} {r.url} -> {r.status}\nPOST: {(r.request.post_data or '')[:500]}\n{body}")
        page.on("response", on_resp)
        await page.goto(URL, wait_until="networkidle", timeout=90_000)
        await asyncio.sleep(5)
        html = await page.content()
        for m in re.finditer(r"(?i)ajax|/api/|getHomeNum|line", html):
            pass
        urls = set(re.findall(r"""["'](/ua/ajax[^"']*|/ajax[^"']*|[^"'\s]*api[^"'\s]*)["']""", html))
        print("\n=== ajax/api в HTML:", urls)
        for m in re.finditer(r"method\s*[:=]\s*['\"](\w+)['\"]", html):
            print("method:", m.group(1))
        # куски скриптов про линии
        for m in re.finditer(r"(?i)(лінія|line_?\d|lines?\b)", html):
            s = html[max(0, m.start()-200):m.end()+200]
            if "script" in s or "function" in s or "=>" in s or "data" in s:
                print("~~", s.replace("\n", " ")[:400])
        await b.close()
asyncio.run(main())
