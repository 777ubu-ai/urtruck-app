"""Календарные даты погрузки и готовности во внешних объявлениях."""
from datetime import date, datetime
from functools import lru_cache
import re


DATE_PATTERN = r"^[0-9]{4}-[0-9]{2}-[0-9]{2}$"
_NUMERIC = re.compile(r"(\d{1,2})([./-])(\d{1,2})\2(\d{4}|\d{2})")
_MONTH_NAMES = {
    name: index for index, name in enumerate(
        "января февраля марта апреля мая июня июля августа сентября октября ноября декабря".split(), 1
    )
}
_NAMED = re.compile(r"(\d{1,2})\s+([а-яё]+)\s+(\d{4})(?:\s*г\.?)?", re.I)


@lru_cache(maxsize=4096)
def loading_day(value):
    """Читаем день из источника без подстановки года или часового пояса."""
    if not isinstance(value, str):
        return None
    value = value.strip()
    try:
        if re.fullmatch(DATE_PATTERN, value):
            return date.fromisoformat(value).isoformat()
        if re.match(r"^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}", value):
            return datetime.fromisoformat(value.replace("Z", "+00:00")).date().isoformat()
        match = _NUMERIC.fullmatch(value)
        if match:
            _, separator, _, year = match.groups()
            year_format = "%Y" if len(year) == 4 else "%y"
            return datetime.strptime(value, f"%d{separator}%m{separator}{year_format}").date().isoformat()
        match = _NAMED.fullmatch(value)
        if match and (month := _MONTH_NAMES.get(match[2].casefold())):
            return date(int(match[3]), month, int(match[1])).isoformat()
    except ValueError:
        return None
    return None


def validate_loading_range(loading_from, loading_to):
    for value in (loading_from, loading_to):
        if value is not None and (not re.fullmatch(DATE_PATTERN, value) or loading_day(value) is None):
            raise ValueError("invalid_loading_date_range")
    if loading_from and loading_to and loading_from > loading_to:
        raise ValueError("invalid_loading_date_range")
