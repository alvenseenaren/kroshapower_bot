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
GAS_URL = os.environ["GAS_URL"]          # адрес веб-приложения Apps Script
SECRET = os.environ["SECRET"]            # тот же секрет, что в Apps Script
GROUP = os.environ.get("GROUP", "3.1")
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
                    return fact
                await asyncio.sleep(1.5)
            html = await page.content()
            fact = extract_fact_from_html(html)
            if fact is None:
                title = await page.title()
                raise RuntimeError(f"На странице нет графика (заголовок: {title!r})")
            return fact
        finally:
            await browser.close()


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
    r = requests.post(f"{GAS_URL}?key={SECRET}", json=payload, timeout=60)
    print("Apps Script ответил:", r.status_code, r.text[:200])


def main():
    fact, err = None, None
    for attempt in range(3):  # сайт иногда перезагружает страницу — пробуем до 3 раз
        try:
            fact = asyncio.run(fetch_fact())
            break
        except Exception as e:
            err = e
            print(f"Попытка {attempt + 1}: ошибка загрузки сайта ДТЭК:", e)
    if fact is None:
        send({"type": "schedule", "ok": False, "error": str(err)[:300]})
        # Не роняем запуск: разовый сбой не повод слать письмо. Если сбои долгие,
        # бот сам покажет в /graph «Давно не удавалось обновить график».
        return
    days = group_days(fact, GROUP)
    print(f"Группа {GROUP}, дни: {list(days)}; обновлено ДТЭК: {fact.get('update')}")
    # Отладка: что именно пришло (1 свет, 0 нет, ? возможно; 48 получасов)
    print("Ключи fact:", list(fact.keys()))
    data = fact.get("data") or {}
    if isinstance(data, dict):
        for ts, groups in data.items():
            names = list(groups.keys()) if isinstance(groups, dict) else type(groups).__name__
            print(f"  день {ts}: группы {names}")
    for d, sl in days.items():
        print(f"  {d}: {sl}")
    for g in ["1.1","1.2","2.1","2.2","3.1","3.2","4.1","4.2","5.1","5.2","6.1","6.2"]:
        for d, sl in group_days(fact, g).items():
            print(f"  все группы {g} {d}: {sl}")
    send({
        "type": "schedule",
        "ok": True,
        "group": GROUP,
        "update": fact.get("update"),
        "fetched_at": datetime.now(TZ).isoformat(timespec="seconds"),
        "days": days,
    })


if __name__ == "__main__":
    main()
