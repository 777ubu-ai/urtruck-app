"""Регрессии запросов ленты и списка сохранённых карточек."""
from contextlib import contextmanager
import pytest

from database import external_freight_dal as dal
from services.external_freight_dates import loading_day


def _records():
    return [
        {
            "id": "feed-query-a",
            "kind": "cargo",
            "source_id": "feed-query-test",
            "source_message_id": "a",
            "source_revision": "1",
            "classification_status": "approved",
            "original_text": "Груз Алматы — Астана",
            "origin": "Алматы",
            "source_published_at": "2026-11-27T00:00:00+00:00",
            "status": "active",
            "amount": 1000,
            "currency": "KZT",
            "price_state": "known",
        },
        {
            "id": "feed-query-b",
            "kind": "cargo",
            "source_id": "feed-query-test",
            "source_message_id": "b",
            "source_revision": "1",
            "classification_status": "approved",
            "original_text": "Груз Шымкент — Алматы",
            "origin": "Шымкент",
            "source_published_at": "2026-11-27T00:01:00+00:00",
            "status": "active",
            "amount": 2000,
            "currency": "KZT",
            "price_state": "known",
        },
    ]


def _records_with_missing_publication_dates():
    records = _records()
    for item_id in ("feed-query-missing-a", "feed-query-missing-b"):
        item = dict(records[0])
        item.update(id=item_id, source_message_id=item_id, source_published_at=None,
                    expires_at="2099-01-01T00:00:00+00:00")
        records.append(item)
    return records


def _track_queries(monkeypatch, plans=None):
    original_get_conn = dal.get_conn
    statements = []

    class ConnectionProxy:
        def __init__(self, connection):
            self._connection = connection

        def execute(self, sql, params=()):
            statements.append(sql)
            if plans is not None and sql.startswith(("SELECT external_freight_items.*", "SELECT DISTINCT currency")):
                plans.append([row[3] for row in self._connection.execute("EXPLAIN QUERY PLAN " + sql, params)])
            return self._connection.execute(sql, params)

        def __getattr__(self, name):
            return getattr(self._connection, name)

    @contextmanager
    def tracked_get_conn():
        with original_get_conn() as connection:
            yield ConnectionProxy(connection)

    monkeypatch.setattr(dal, "get_conn", tracked_get_conn)
    return statements


@pytest.mark.parametrize(("value", "expected"), [
    ("16.12.2026", "2026-12-16"),
    ("16/12/26", "2026-12-16"),
    ("16-12-2026", "2026-12-16"),
    ("16 декабря 2026 г.", "2026-12-16"),
    ("2026-12-16T00:01:00+05:00", "2026-12-16"),
    ("2026-12-16T23:59:00-05:00", "2026-12-16"),
    ("29.02.2026", None),
    ("16 декабря", None),
    ("Завтра", None),
])
def test_loading_day_parses_explicit_calendar_dates(value, expected):
    assert loading_day(value) == expected


def test_loading_filter_counts_before_cursor_and_sorts_by_publication(monkeypatch, tmp_path):
    monkeypatch.setenv("EXTERNAL_FREIGHT_DB_PATH", str(tmp_path / "external.sqlite3"))
    dal.init_schema()
    oldest, newest = _records()
    oldest["loading_date"] = "17/12/2026"
    newest["loading_date"] = "16 декабря 2026"
    outside = {**newest, "id": "outside", "source_message_id": "outside", "loading_date": "22.12.2026"}
    unknown = {**newest, "id": "unknown", "source_message_id": "unknown", "loading_date": "17 декабря"}
    dal.import_records([oldest, newest, outside, unknown])

    filters = {"kind": "cargo", "loading_from": "2026-12-16", "loading_to": "2026-12-17", "limit": 1}
    first = dal.list_items(**filters)
    second = dal.list_items(**filters, cursor=first["next_cursor"])
    assert [part["items"][0]["id"] for part in (first, second)] == [newest["id"], oldest["id"]]
    assert first["total"] == second["total"] == 2
    assert first["has_more"] and not second["has_more"]
    with pytest.raises(ValueError, match="invalid_cursor"):
        dal.list_items(**{**filters, "loading_to": "2026-12-22"}, cursor=first["next_cursor"])
    assert dal.list_items(kind="cargo")["total"] == 4


def test_newest_first_page_uses_publication_index_and_skips_currency_scan(monkeypatch, tmp_path):
    monkeypatch.setenv("EXTERNAL_FREIGHT_DB_PATH", str(tmp_path / "external.sqlite3"))
    dal.init_schema()
    dal.import_records(_records())
    statements = _track_queries(monkeypatch)

    result = dal.list_items(kind="cargo", limit=1)

    page_queries = [sql for sql in statements if sql.startswith("SELECT external_freight_items.* FROM external_freight_items")]
    assert len(page_queries) == 1
    assert "INDEXED BY ix_external_freight_publication" in page_queries[0]
    assert not any("SELECT DISTINCT currency" in sql for sql in statements)
    assert [item["id"] for item in result["items"]] == ["feed-query-b"]
    assert result["total"] == 2
    assert result["has_more"] is True
    assert result["price_currencies"] == []


def test_price_sort_still_checks_currency_and_keeps_price_order(monkeypatch, tmp_path):
    monkeypatch.setenv("EXTERNAL_FREIGHT_DB_PATH", str(tmp_path / "external.sqlite3"))
    dal.init_schema()
    dal.import_records(_records())
    statements = _track_queries(monkeypatch)

    result = dal.list_items(kind="cargo", sort="price_asc", limit=2)

    assert any("SELECT DISTINCT currency" in sql for sql in statements)
    assert [item["id"] for item in result["items"]] == ["feed-query-a", "feed-query-b"]
    assert result["price_currencies"] == ["KZT"]
    assert result["price_sort_available"] is True


def test_total_uses_same_filters_and_is_not_limited_by_cursor(monkeypatch, tmp_path):
    monkeypatch.setenv("EXTERNAL_FREIGHT_DB_PATH", str(tmp_path / "external.sqlite3"))
    dal.init_schema()
    dal.import_records(_records())
    filtered = dal.list_items(kind="cargo", origin="Алматы", limit=1)
    first = dal.list_items(kind="cargo", limit=1)
    second = dal.list_items(kind="cargo", limit=1, cursor=first["next_cursor"])
    assert filtered["total"] == 1
    assert filtered["items"][0]["id"] == "feed-query-a"
    assert first["total"] == second["total"] == 2
    assert first["items"][0]["id"] == "feed-query-b"
    assert second["items"][0]["id"] == "feed-query-a"


def test_newest_cursor_continues_through_missing_publication_dates_without_duplicates(monkeypatch, tmp_path):
    monkeypatch.setenv("EXTERNAL_FREIGHT_DB_PATH", str(tmp_path / "external.sqlite3"))
    dal.init_schema()
    dal.import_records(_records_with_missing_publication_dates())
    # Model a source-confirmed active row with a valid expiry and no publication
    # timestamp; the UI must keep it visible without inventing a publication date.
    with dal.get_conn() as connection:
        connection.execute(
            "UPDATE external_freight_items SET status='active', expires_at='2099-01-01T00:00:00+00:00' "
            "WHERE id LIKE 'feed-query-missing-%'"
        )

    first = dal.list_items(kind="cargo", limit=2)
    second = dal.list_items(kind="cargo", limit=1, cursor=first["next_cursor"])
    third = dal.list_items(kind="cargo", limit=1, cursor=second["next_cursor"])

    ids = [item["id"] for page in (first, second, third) for item in page["items"]]
    assert ids == ["feed-query-b", "feed-query-a", "feed-query-missing-b", "feed-query-missing-a"]
    assert len(ids) == len(set(ids)) == 4
    assert third["has_more"] is False


def test_saved_pages_start_from_the_owners_bookmarks(monkeypatch, tmp_path):
    monkeypatch.setenv("EXTERNAL_FREIGHT_DB_PATH", str(tmp_path / "external.sqlite3"))
    dal.init_schema()
    dal.import_records(_records())
    dal.set_bookmark("first-owner", "feed-query-a", "cargo", True)
    dal.set_bookmark("first-owner", "feed-query-b", "cargo", True)
    dal.set_bookmark("second-owner", "feed-query-a", "cargo", True)
    plans = []
    _track_queries(monkeypatch, plans)

    filters = {"kind": "cargo", "owner_id": "first-owner", "saved_only": True, "sort": "price_desc", "limit": 1}
    first = dal.list_items(**filters)
    second = dal.list_items(**filters, cursor=first["next_cursor"])
    other = dal.list_items(**{**filters, "owner_id": "second-owner"})

    assert [item["id"] for item in first["items"]] == ["feed-query-b"]
    assert [item["id"] for item in second["items"]] == ["feed-query-a"]
    assert first["price_currencies"] == ["KZT"]
    assert second["has_more"] is False
    assert [item["id"] for item in other["items"]] == ["feed-query-a"]
    assert plans
    for plan in plans:
        index_lookups = [step for step in plan if step.startswith("SEARCH")]
        assert "external_freight_bookmarks" in index_lookups[0]
        assert "(owner_id=?)" in index_lookups[0]
        assert "external_freight_items" in index_lookups[1]
        assert "(id=?)" in index_lookups[1]
