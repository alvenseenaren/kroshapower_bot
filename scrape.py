"""
Запускается в GitHub Actions раз в 10 минут.
Открывает сайт ДТЭК настоящим браузером, достаёт график нужной группы
и отправляет его в скрипт Google (Apps Script), который уже общается с Telegram.
"""

import asyncio
import json
import os
import re
import sys
from datetime import datetime
from zoneinfo import ZoneInfo

import requests

DTEK_URL = os.environ.get("DTEK_URL", "https://www.dtek-oem.com.ua/ua/shutdowns")
GAS_URL = os.environ.get("GAS_URL", "")  # адрес веб-приложения Apps Script (пусто — только вывести в лог)
SECRET = os.environ.get("SECRET", "")    # тот же секрет, что в Apps Script
GROUP = os.environ.get("GROUP", "3.1")        # запасной вариант, если адрес не сработает
CITY = os.environ.get("CITY", "")              # например: м. Одеса
STREET = os.environ.get("STREET", "")          # например: вул. Зоопаркова
HOUSE = os.environ.get("HOUSE", "")            # например: 2
LINE = int(os.environ.get("LINE", "2"))        # номер вкладки «Лінія N»
TZ = ZoneInfo("Europe/Kyiv")

# Значения часа на сайте ДТЭК -> две получасовки.
# В строке графика: 1 = свет есть, 0 = света нет, ? = возможно отключение
HALVES = {
    "yes": "11", "no": "00", "first": "01", "second": "10",
    "maybe": "??", "mfirst": "?1", "msecond": "1?",
}


def extract_fact_from_html(html: str):
    m = re.search(r"DisconSchedule\.fact\s*=\s*", html)
    if not m:
        return None
    try:
        return json.JSONDecoder().raw_decode(html, m.end())[0]
    except json.JSONDecodeError:
        return None


# Классы клеток таблицы на сайте -> две получасовки (1 свет, 0 нет, ? возможно)
CELL = {
    "cell-non-scheduled": "11",
    "cell-scheduled": "00",
    "cell-first-half": "01",
    "cell-second-half": "10",
}


def cells_to_slots(classes):
    out = ""
    for c in classes:
        if "maybe" in c:
            out += "??"
        else:
            out += next((v for k, v in CELL.items() if k in c.split()), "11")
    return out if len(out) == 48 else None


async def close_popups(page):
    """Закрыть всплывающее объявление сайта кнопкой «закрыть», как сделал бы человек."""
    for _ in range(4):
        if not await page.locator(".micromodal-slide.is-open").count():
            return
        btn = page.locator(".micromodal-slide.is-open button[data-micromodal-close], "
                           ".micromodal-slide.is-open .modal__close")
        try:
            if await btn.count():
                await btn.first.click(timeout=5000)
            else:
                await page.keyboard.press("Escape")
        except Exception:
            await page.keyboard.press("Escape")
        await asyncio.sleep(1)


async def pick(page, sel, text, want):
    """Ввести текст в поле и выбрать подсказку — как это делает посетитель."""
    await close_popups(page)
    await page.locator(sel).first.scroll_into_view_if_needed()
    await page.click(sel, timeout=15000)
    await page.fill(sel, "")
    await page.type(sel, text, delay=60)
    loc = page.locator('[id$="autocomplete-list"] div, .autocomplete-items div').filter(
        has_text=re.compile(want, re.I)
    )
    await loc.first.wait_for(timeout=15000)
    await loc.first.click()
    await asyncio.sleep(1.5)


async def read_line_table(page):
    """Клетки таблицы нужной линии (24 штуки) или None."""
    return await page.evaluate(
        """(line) => {
          const tables = [...document.querySelectorAll('table')].filter(t => t.querySelectorAll('td[class*="cell-"]').length >= 24);
          const t = tables[Math.min(line, tables.length) - 1];
          if (!t) return null;
          return [...t.querySelectorAll('td[class*="cell-"]')].slice(0, 24).map(td => td.className);
        }""",
        LINE,
    )


async def read_address(page):
    """Вводит адрес и читает вкладку «Лінія N» на сегодня."""
    await page.wait_for_selector("#discon_form #city", timeout=30000)
    await asyncio.sleep(4)  # объявление на сайте всплывает с задержкой
    await close_popups(page)
    await pick(page, "#discon_form #city", CITY.split(".")[-1].strip()[:5], r"^\s*" + re.escape(CITY) + r"\s*$")
    await pick(page, "#discon_form #street", STREET.split(".")[-1].strip()[:6], r"^\s*" + re.escape(STREET) + r"\s*$")
    await pick(page, "#discon_form #house_num", HOUSE, r"^\s*" + re.escape(HOUSE) + r"\s*$")
    await asyncio.sleep(4)
    today = await read_line_table(page)
    # Завтрашний график берём из опубликованных данных той же группы (см. main):
    # вкладка «на завтра» может быть пустой, пока ДТЭК не выложил график.
    return {"today": cells_to_slots(today)} if today else {}


async def fetch_fact():
    from playwright.async_api import async_playwright

    async with async_playwright() as p:
        browser = await p.chromium.launch(headless=True)
        try:
            ctx = await browser.new_context(
                locale="uk-UA",
                timezone_id="Europe/Kyiv",
                user_agent=(
                    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
                    "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
                ),
            )
            page = await ctx.new_page()
            await page.goto(DTEK_URL, wait_until="domcontentloaded", timeout=60_000)
            for _ in range(20):
                try:
                    fact = await page.evaluate(
                        "() => (window.DisconSchedule && window.DisconSchedule.fact)"
                        " ? JSON.parse(JSON.stringify(window.DisconSchedule.fact)) : null"
                    )
                except Exception:
                    # страница перезагрузилась (защита сайта) — подождём и попробуем снова
                    fact = None
                if fact:
                    break
                await asyncio.sleep(1.5)
            if not fact:
                fact = extract_fact_from_html(await page.content())
            # Объявление на странице: какой режим отключений сегодня действует
            notice = await page.evaluate("""() => {
              const e = document.querySelector('#modal-attention .m-attention__body') || document.querySelector('#modal-attention');
              return e ? (e.innerText || '').trim() : '';
            }""")
            fact["_notice"] = notice
            if fact is None:
                title = await page.title()
                raise RuntimeError(f"На странице нет графика (заголовок: {title!r})")
            addr = {}
            if CITY and STREET and HOUSE:
                try:
                    addr = await read_address(page)
                except Exception as e:
                    print("Не удалось прочитать график по адресу, беру по группе:", str(e).splitlines()[0])
                    for line in str(e).splitlines():
                        if "intercepts" in line:
                            print("  мешает:", line.strip()[:200])
                            break
            return fact, addr
        finally:
            await browser.close()



def detect_regime(text: str) -> str:
    """По тексту объявления ДТЭК: emergency / stabilization / '' (не понятно).
    Смотрим на то, что «діють/застосовуються», а не на любое упоминание:
    фраза «уникнути екстрених відключень» не значит, что они действуют."""
    t = (text or "").lower().replace("’", "'")
    m = re.findall(r"(?:діють|діє|застосовуються|застосовуємо|запроваджено|запроваджені|введено|введені)\s+([^.\n]{0,60}?)відключен", t)
    found = " ".join(m)
    if "екстрен" in found or "аварійн" in found:
        return "emergency"
    if "стабілізац" in found or "погодинн" in found or "графік" in found:
        return "stabilization"
    return ""


def group_days(fact: dict, group: str) -> dict:
    key = f"GPV{group}"
    data = fact.get("data") or {}
    if not isinstance(data, dict):
        return {}
    today = datetime.now(TZ).date()
    days = {}
    for ts, groups in data.items():
        try:
            day = datetime.fromtimestamp(int(ts), TZ).date()
        except (TypeError, ValueError):
            continue
        if day < today or not isinstance(groups, dict) or key not in groups:
            continue
        hours = groups[key]
        days[day.isoformat()] = "".join(
            HALVES.get(str(hours.get(str(h), "yes")), "11") for h in range(1, 25)
        )
    return dict(sorted(days.items()))


def send(payload: dict):
    if not GAS_URL:
        print("GAS_URL не задан — никуда не отправляю")
        return
    r = requests.post(f"{GAS_URL}?key={SECRET}", json=payload, timeout=60)
    print("Apps Script ответил:", r.status_code, r.text[:200])


def main():
    fact, addr, err = None, {}, None
    for attempt in range(3):  # сайт иногда перезагружает страницу — пробуем до 3 раз
        try:
            fact, addr = asyncio.run(fetch_fact())
            break
        except Exception as e:
            err = e
            print(f"Попытка {attempt + 1}: ошибка загрузки сайта ДТЭК:", e)
    if fact is None:
        send({"type": "schedule", "ok": False, "error": str(err)[:300]})
        # Не роняем запуск: разовый сбой не повод слать письмо. Если сбои долгие,
        # бот сам покажет в /graph «Давно не удавалось обновить график».
        return
    group = GROUP
    today_iso = datetime.now(TZ).date().isoformat()
    if addr.get("today"):
        # Какая группа сейчас у «Лінія N» по адресу — ищем совпадение среди всех групп
        groups = sorted({k[3:] for g in (fact.get("data") or {}).values() if isinstance(g, dict) for k in g})
        matches = [g for g in groups if group_days(fact, g).get(today_iso) == addr["today"]]
        # Если таблица по адресу ни с одной группой не совпала (ДТЭК как раз обновляет данные) — остаёмся на своей
        group = GROUP if (GROUP in matches or not matches) else matches[0]
        print(f"По адресу Лінія {LINE}: совпадает с группами {matches} -> {group}")
        days = {today_iso: addr["today"]}
        if group in groups:
            for d, sl in group_days(fact, group).items():
                if d > today_iso:
                    days[d] = sl
    else:
        days = group_days(fact, GROUP)
    print(f"Группа {group}, дни: {list(days)}; обновлено ДТЭК: {fact.get('update')}")
    notice = (fact.get("_notice") or "").replace("Шановні клієнти!", "").strip()
    regime = detect_regime(notice)
    print(f"Режим: {regime or '—'}; объявление: {notice[:120]!r}")
    # Отладка: что именно пришло (1 свет, 0 нет, ? возможно; 48 получасов)
    print("Ключи fact:", list(fact.keys()))
    data = fact.get("data") or {}
    if isinstance(data, dict):
        for ts, groups in data.items():
            names = list(groups.keys()) if isinstance(groups, dict) else type(groups).__name__
            print(f"  день {ts}: группы {names}")
    for d, sl in days.items():
        print(f"  {d}: {sl}")

    send({
        "type": "schedule",
        "ok": True,
        "group": group,
        "line": LINE,
        "regime": regime,
        "notice": notice[:700],
        "update": fact.get("update"),
        "fetched_at": datetime.now(TZ).isoformat(timespec="seconds"),
        "days": days,
    })


if __name__ == "__main__":
    main()
