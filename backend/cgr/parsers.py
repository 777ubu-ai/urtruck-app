"""Парсеры публичных реестров cgr.qoldau.kz.

Разведка выполнена 2026-06-13 — см. docs/cgr/CGR_DISCOVERY.md.
Источник: SSR HTML (bs4 + lxml). Фикстуры: backend/tests/cgr/fixtures/.

Поток А (публичные данные, без авторизации):
  - /ru/registry/checkpoint/list  → справочник погранпереходов
  - /ru/registry/public-list      → реестр очереди: Пункт · ГРНЗ · Дата · Статус
    (ИИН/ФИО НЕ публикуются — только госномер; privacy-safe)

ВАЖНО: в публичном реестре НЕТ «номера брони» — личный поиск водителя идёт
по ГРНЗ (госномеру ТС) через фильтр ?flTruckNumber=...

Блок-лист (/ru/information/blocked-users) — пока НЕ реализован (этап 1.4 PII).
Операторский API cgr-api.qoldau.kz (Checkpoint/WaitingArea) — не для агрегатора.
"""
import re
from typing import Iterable

from bs4 import BeautifulSoup

from .exceptions import CGRParseError
from .schemas import BlocklistEntry


# Маппинг человекочитаемых статусов CGR → наши коды.
# Значения flStatus: WaitingPayment, NotPaid, Validating, ReviewFailed,
# Pending (=В очереди), Cancelled (=Пропуск отозван) и др.
_STATUS_MAP = [
    ("в очереди", "in_queue"),
    ("въехал", "entered"),
    ("пересёк", "crossed"),
    ("пересек", "crossed"),
    ("пропуск отозван", "revoked"),
    ("отозван из листа ожидания", "waitlist_revoked"),
    ("снят с листа ожидания", "waitlist_expired"),
    ("пропуск аннулирован", "annulled"),
    ("аннулирован", "annulled"),
    ("пропуск просрочен", "overdue"),
    ("производится оплата", "payment"),
    ("оплата не произведена", "not_paid"),
    ("проверка провалена", "review_failed"),
    ("производится проверка", "validating"),
    ("вызван", "called"),
]


def normalize_status(raw: str) -> dict:
    """'В очереди Опаздывает' → {code:'in_queue', is_late:True, raw:'...'}."""
    low = (raw or "").lower()
    code = "unknown"
    for needle, c in _STATUS_MAP:
        if needle in low:
            code = c
            break
    return {"code": code, "is_late": "опазд" in low, "raw": (raw or "").strip()}


def _normalize_plate(plate: str) -> str:
    """ГРНЗ → верхний регистр без пробелов/дефисов для надёжного сравнения."""
    return re.sub(r"[\s\-]", "", (plate or "")).upper()


def parse_public_list(html: str) -> list[dict]:
    """Парсит одну страницу /ru/registry/public-list в список строк очереди.

    Returns:
        [{checkpoint, plate, queue_datetime, status: {code,is_late,raw}}]

    Raises:
        CGRParseError: если таблица не найдена / структура изменилась.
    """
    soup = BeautifulSoup(html or "", "lxml")
    table = None
    for candidate in soup.find_all("table"):
        header = candidate.find("tr")
        names = [cell.get_text(" ", strip=True).lower() for cell in header.find_all("th")] if header else []
        if (len(names) >= 4
            and ("пункт пропуска" in names[0] or "кпп" in names[0])
            and ("номерной знак" in names[1] or "грнз" in names[1])
            and "дат" in names[2] and "статус" in names[3]):
            table = candidate
            break
    if table is None:
        raise CGRParseError("public-list: таблица реестра не найдена (формат изменился?)")

    rows: list[dict] = []
    for tr in table.find_all("tr")[1:]:  # пропускаем заголовок
        tds = tr.find_all("td")
        if len(tds) < 4:
            continue
        checkpoint = tds[0].get_text(" ", strip=True)
        plate = tds[1].get_text(" ", strip=True)
        when = tds[2].get_text(" ", strip=True)
        status_raw = tds[3].get_text(" ", strip=True)
        if not checkpoint and not plate:
            continue
        rows.append({
            "checkpoint": checkpoint,
            "plate": _normalize_plate(plate),
            "queue_datetime": when,
            "status": normalize_status(status_raw),
        })
    return rows


def parse_booking_lookups(payload: str | dict, plate: str) -> list[dict]:
    """Return every matching booking row on the public-list response page."""
    if isinstance(payload, dict):
        raise CGRParseError("public-list ожидался HTML, получен dict")
    target = _normalize_plate(plate)
    matches = [row for row in parse_public_list(payload) if row["plate"] == target]
    return [{
        "plate": row["plate"],
        "status": row["status"]["code"],
        "is_late": row["status"]["is_late"],
        "status_raw": row["status"]["raw"],
        "queue_datetime": row["queue_datetime"],
        "checkpoint": row["checkpoint"],
    } for row in matches]


def inspect_booking_page(payload: str, plate: str, date_from: str, date_to: str) -> dict:
    """Parse one requested registry page and verify its echoed filters/page links."""
    if not isinstance(payload, str):
        raise CGRParseError("public-list ожидался HTML, получен неожиданный ответ")
    soup = BeautifulSoup(payload, "lxml")
    values = {item.get("name"): (item.get("value") or "").strip()
              for item in soup.select("input[name]")}
    echoed = (
        _normalize_plate(values.get("flTruckNumber", "")) == _normalize_plate(plate)
        and values.get("flDate_from") == date_from
        and values.get("flDate_to") == date_to
    )
    rows = parse_booking_lookups(payload, plate)
    pages = []
    for link in soup.select(".pagination a[href]"):
        label = link.get_text(" ", strip=True)
        if label.isdigit():
            pages.append(int(label))
    return {"bookings": rows, "filters_verified": echoed,
            "last_page": max(pages, default=1)}


def parse_booking_lookup(payload: str | dict, plate: str) -> dict | None:
    """Compatibility helper returning the newest matching row, if present."""
    bookings = parse_booking_lookups(payload, plate)
    return bookings[0] if bookings else None


def count_queue_by_checkpoint(rows: Iterable[dict]) -> dict[str, int]:
    """Сводка длины очереди по пунктам: считаем статус in_queue.

    Используется scoreboard-сервисом поверх страниц ?flStatus=Pending.
    """
    counts: dict[str, int] = {}
    for r in rows:
        if r["status"]["code"] == "in_queue" and r["checkpoint"]:
            counts[r["checkpoint"]] = counts.get(r["checkpoint"], 0) + 1
    return counts


def parse_checkpoint_list(html: str) -> list[dict]:
    """Парсит /ru/registry/checkpoint/list — справочник переходов.

    Имена идут парами «KZ-сторона - Соседняя-сторона» (напр. «Достык - Алашанькоу»).

    Returns:
        [{name, side_kz, side_neighbor}] — то, что реально публикует CGR.
    """
    soup = BeautifulSoup(html or "", "lxml")
    seen: set[str] = set()
    out: list[dict] = []
    pat = re.compile(
        r"^[\w.\- ]*[А-Яа-яA-Za-z]{2,}[\w. ]*\s-\s[\w.\- ]*[А-Яа-яA-Za-z]{2,}[\w. ]*$"
    )
    for el in soup.find_all(string=lambda s: s and " - " in s):
        t = el.strip()
        if not (4 < len(t) < 60):
            continue
        if "пропуск" in t.lower() or "очеред" in t.lower():
            continue
        if not pat.match(t) or t in seen:
            continue
        seen.add(t)
        left, _, right = t.partition(" - ")
        out.append({"name": t, "side_kz": left.strip(), "side_neighbor": right.strip()})
    return out


# --- Блок-лист: НЕ реализован (этап 1.4, PII-критично) ---
def parse_blocklist_page(payload: str | dict, iin_salt: str) -> Iterable[BlocklistEntry]:
    raise NotImplementedError(
        "parse_blocklist_page: требуется разведка 1.4 (какие поля публикует CGR). "
        "См. docs/cgr/CGR_DISCOVERY.md."
    )


# Обратная совместимость: старый scoreboard_service импортирует parse_scoreboard.
# Реальное табло теперь собирается scoreboard-сервисом из public-list
# (агрегация in_queue по пунктам), поэтому здесь — тонкий адаптер: на вход
# страница public-list, на выход — счётчики по чекпоинтам.
def parse_scoreboard(payload: str | dict) -> dict[str, int]:
    if isinstance(payload, dict):
        raise CGRParseError("scoreboard ожидался HTML public-list, получен dict")
    return count_queue_by_checkpoint(parse_public_list(payload))
