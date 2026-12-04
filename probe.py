"""Временная проверка: как устроена форма адреса на странице графиков (только чтение страницы)."""
import asyncio
from playwright.async_api import async_playwright

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(headless=True)
        ctx = await b.new_context(locale="uk-UA", timezone_id="Europe/Kyiv", viewport={"width": 1280, "height": 1800},
            user_agent="Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
        pg = await ctx.new_page()
        await pg.goto("https://www.dtek-oem.com.ua/ua/shutdowns", wait_until="domcontentloaded", timeout=60000)
        for _ in range(20):
            if await pg.evaluate("() => !!(window.DisconSchedule && window.DisconSchedule.fact)"):
                break
            await asyncio.sleep(1.5)
        form = await pg.evaluate("""() => {
          const f = document.querySelector('#discon_form') || document.querySelector('form');
          const pick = el => ({tag: el.tagName, id: el.id, name: el.name, cls: el.className, type: el.type, ph: el.placeholder});
          return {
            formId: f ? f.id : null,
            inputs: f ? [...f.querySelectorAll('input,select,button')].map(pick) : [],
            tabs: [...document.querySelectorAll('[class*=tab], [class*=line], [data-line]')].slice(0, 20).map(e => ({tag: e.tagName, id: e.id, cls: e.className, text: (e.innerText||'').trim().slice(0, 40)})),
            dsKeys: Object.keys(window.DisconSchedule || {}),
          };
        }""")
        import json
        print("FORM", json.dumps(form, ensure_ascii=False)[:4000])
        await b.close()

asyncio.run(main())
