"""Временная проверка: ввести адрес в форму как посетитель и прочитать таблицу «Лінія 1»."""
import asyncio, json, re
from playwright.async_api import async_playwright

async def pick(pg, sel, text, want):
    await pg.click(sel)
    await pg.fill(sel, "")
    await pg.type(sel, text, delay=80)
    await asyncio.sleep(2)
    items = await pg.evaluate("""(sel) => {
      const inp = document.querySelector(sel);
      const box = inp.closest('.form__group, .autocomplete, div');
      const list = document.querySelectorAll('.autocomplete-items div, [id$="autocomplete-list"] div');
      return [...list].map(d => d.innerText.trim()).slice(0, 15);
    }""", sel)
    print("ITEMS", sel, json.dumps(items, ensure_ascii=False))
    loc = pg.locator('[id$="autocomplete-list"] div, .autocomplete-items div').filter(has_text=re.compile(want, re.I))
    n = await loc.count()
    print("MATCH", sel, n)
    if n:
        await loc.first.click()
    await asyncio.sleep(1.5)

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(headless=True)
        ctx = await b.new_context(locale="uk-UA", timezone_id="Europe/Kyiv", viewport={"width": 1280, "height": 1800},
            user_agent="Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
        pg = await ctx.new_page()
        await pg.goto("https://www.dtek-oem.com.ua/ua/shutdowns", wait_until="domcontentloaded", timeout=60000)
        await pg.wait_for_selector("#discon_form #city", timeout=30000)
        await asyncio.sleep(3)
        # закрыть всплывающее объявление, если оно открыто
        for _ in range(3):
            if await pg.locator("#modal-attention.is-open").count():
                btn = pg.locator("#modal-attention button[data-micromodal-close], #modal-attention .modal__close")
                if await btn.count():
                    await btn.first.click()
                else:
                    await pg.keyboard.press("Escape")
                await asyncio.sleep(1)
        print("MODAL_OPEN", await pg.locator(".micromodal-slide.is-open").count())
        await pick(pg, "#discon_form #city", "Одеса", r"^м\.\s*Одеса$")
        await pick(pg, "#discon_form #street", "Зоопарк", r"Зоопаркова")
        await pick(pg, "#discon_form #house_num", "2", r"^2$")
        await asyncio.sleep(4)
        html = await pg.evaluate("""() => {
          const t = document.querySelector('.discon-schedule-table') || document.querySelector('#tableRenderElem');
          return t ? t.outerHTML : null;
        }""")
        print("TABLELEN", len(html or ""))
        print("TABLE", (html or "")[:6000])
        await b.close()

asyncio.run(main())
