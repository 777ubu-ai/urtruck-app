"""Server-side search filters must run before pagination and sorting."""
import uuid
from datetime import datetime, timezone

import pytest

from api import marketplace
from database.db import get_conn
from tests.test_market_dashboard import as_user, client


@pytest.fixture(autouse=True)
def isolated_market_database(tmp_path, monkeypatch):
    # Каждая проверка получает собственную схему и не видит чужие объявления.
    from database import db
    from tests.conftest import _rebuild_all_schemas

    path = str(tmp_path / "market.db")
    monkeypatch.setenv("DB_PATH", path)
    monkeypatch.setattr(db.config, "DB_PATH", path)
    monkeypatch.setattr(db, "_WAL_INITIALIZED", False)
    monkeypatch.setattr(db, "_MARKET_EXPIRY_LAST_RUN", float("-inf"))
    monkeypatch.setattr(db, "_MARKET_EXPIRY_LAST_PROBE", float("-inf"))
    _rebuild_all_schemas()


def _seed(kind, *, city, country, amount, currency, day, owner=None):
    item_id = "search-" + uuid.uuid4().hex
    with get_conn() as c:
        if kind == "cargo":
            c.execute(
                "INSERT INTO cargos (id,owner_id,from_city,to_city,cargo_desc,cargo_type,price,currency,pickup_date,status,created_at,published_at,from_country,to_country) "
                "VALUES (?,?,?,?,?,?,?,?,?,'active','2026-10-15 00:00:00','2026-10-15 00:00:00',?,?)",
                (item_id, owner or "shipper-" + uuid.uuid4().hex, city, "Поти", "Обычный груз", "tent", amount, currency, day, country, "GE"),
            )
        else:
            c.execute(
                "INSERT INTO trips (id,driver_id,driver_name,from_city,to_city,truck_type,price,currency,departure,status,created_at,published_at,from_country,to_country) "
                "VALUES (?,?,? ,?, 'Поти','tent',?,?,?,'active','2026-10-15 00:00:00','2026-10-15 00:00:00',?,'GE')",
                (item_id, owner or "driver-" + uuid.uuid4().hex, "Verified Carrier", city, amount, currency, day, country),
            )
    return item_id


@pytest.mark.parametrize("kind,endpoint", [("cargo", "cargos"), ("trip", "trips")])
def test_search_filters_apply_before_page_and_price_sort_is_currency_scoped(kind, endpoint):
    matching_late = _seed(kind, city="Ош", country="KG", amount=1200, currency="KZT", day="2099-10-20")
    _seed(kind, city="Ош", country="KG", amount=500, currency="USD", day="2099-10-20")
    _seed(kind, city="Ош", country="KG", amount=800, currency="KZT", day="2099-10-25")
    _seed(kind, city="Брест", country="BY", amount=100, currency="KZT", day="2099-10-20")

    params = {
        "from_city": "Ош", "from_country": "KG", "to_country": "GE",
        "date_from": "2099-10-20", "date_to": "2099-10-20",
        "min_price": 1000, "currency": "KZT", "sort_by": "price_asc",
        "limit": 1, "offset": 0,
    }
    response = client.get(f"/api/v1/market/{endpoint}", params=params)
    assert response.status_code == 200, response.text
    payload = response.json()
    rows = payload[endpoint]
    assert [row["id"] for row in rows] == [matching_late]
    assert payload["search_contract"] == 1
    assert payload["page_count"] == 1
    assert payload["has_more"] is False


def test_invalid_search_bounds_and_cross_currency_price_sort_are_rejected():
    assert client.get("/api/v1/market/cargos", params={"min_price": 200, "max_price": 100, "currency": "USD"}).status_code == 422
    assert client.get("/api/v1/market/trips", params={"sort_by": "price_asc"}).status_code == 422
    assert client.get("/api/v1/market/trips", params={"sort_by": "sql desc", "currency": "USD"}).status_code == 422


def test_price_order_is_global_within_selected_currency_and_date_filter_accepts_legacy_day_format():
    expensive = _seed("cargo", city="Минск", country="BY", amount=5000, currency="USD", day="20.10.2099")
    cheap = _seed("cargo", city="Минск", country="BY", amount=1000, currency="USD", day="2099-10-20")
    _seed("cargo", city="Минск", country="BY", amount=10, currency="KZT", day="2099-10-20")

    response = client.get("/api/v1/market/cargos", params={
        "from_city": "Минск", "date_from": "2099-10-20", "date_to": "2099-10-20",
        "currency": "USD", "sort_by": "price_asc", "limit": 50,
    })
    assert response.status_code == 200, response.text
    rows = response.json()["cargos"]
    assert [row["id"] for row in rows] == [cheap, expensive]
    assert all(row["currency"] == "USD" for row in rows)


def test_price_sort_has_stable_global_pages_and_saved_match_after_first_page(monkeypatch):
    ids = [
        _seed("cargo", city="Астана", country="KZ", amount=amount, currency="USD", day="2099-10-20", owner="page-owner")
        for amount in range(1, 61)
    ]
    late_saved = ids[-1]
    with get_conn() as c:
        c.execute(
            "INSERT INTO favorites (user_id,item_type,item_id) VALUES ('page-owner','cargo',?)",
            (late_saved,),
        )

    second = client.get("/api/v1/market/cargos", params={
        "from_city": "Астана", "currency": "USD", "sort_by": "price_asc", "limit": 10, "offset": 50,
    })
    assert second.status_code == 200, second.text
    assert [row["price"] for row in second.json()["cargos"]] == list(range(51, 61))
    assert second.json()["has_more"] is False

    monkeypatch.setattr(marketplace, "_maybe_user", lambda _authorization: {"id": "page-owner"})
    saved = client.get("/api/v1/market/cargos", params={"saved_only": "true"})
    assert saved.status_code == 200, saved.text
    assert [row["id"] for row in saved.json()["cargos"]] == [late_saved]


def test_saved_only_is_owner_scoped_and_requires_auth(monkeypatch):
    saved_id = _seed("cargo", city="Ош", country="KG", amount=1200, currency="KZT", day="2099-10-20", owner="favorite-owner")
    _seed("cargo", city="Ош", country="KG", amount=900, currency="KZT", day="2099-10-20", owner="other-owner")
    with get_conn() as c:
        c.execute("INSERT INTO favorites (user_id,item_type,item_id) VALUES ('favorite-owner','cargo',?)", (saved_id,))

    denied = client.get("/api/v1/market/cargos", params={"saved_only": "true"})
    assert denied.status_code == 401

    monkeypatch.setattr(marketplace, "_maybe_user", lambda _authorization: {"id": "favorite-owner"})
    response = client.get("/api/v1/market/cargos", params={"saved_only": "true"})
    assert response.status_code == 200, response.text
    assert [item["id"] for item in response.json()["cargos"]] == [saved_id]


def test_saved_only_lookup_uses_owner_type_item_index():
    with get_conn() as c:
        plan = c.execute(
            "EXPLAIN QUERY PLAN SELECT 1 FROM cargos "
            "WHERE EXISTS (SELECT 1 FROM favorites f "
            "WHERE f.user_id = ? AND f.item_type = ? AND f.item_id = cargos.id)",
            ("owner", "cargo"),
        ).fetchall()
    details = " ".join(row["detail"] for row in plan)
    assert "sqlite_autoindex_favorites_1" in details


@pytest.mark.parametrize("kind,endpoint", [("cargo", "cargos"), ("trip", "trips")])
def test_total_counts_all_visible_filtered_rows_across_pages(kind, endpoint):
    city = "Рубеж" + uuid.uuid4().hex[:10]
    ids = [_seed(kind, city=city, country="KZ", amount=100 + i,
                 currency="KZT", day="2099-10-20") for i in range(3)]
    hidden = _seed(kind, city=city, country="KZ", amount=200,
                   currency="KZT", day="2099-10-20")
    with get_conn() as c:
        if kind == "cargo":
            c.execute("UPDATE cargos SET cargo_desc='test' WHERE id=?", (hidden,))
        else:
            c.execute("UPDATE trips SET driver_name='test' WHERE id=?", (hidden,))
    found = []
    offset = 0
    while True:
        response = client.get(f"/api/v1/market/{endpoint}", params={
            "from_city": city, "currency": "KZT", "limit": 1, "offset": offset,
        })
        assert response.status_code == 200, response.text
        page = response.json()
        assert page["total"] == 3
        assert page["page_count"] == len(page[endpoint])
        found.extend(row["id"] for row in page[endpoint])
        if not page["has_more"]:
            break
        assert page["next_offset"] > offset
        offset = page["next_offset"]
    assert len(found) == len(set(found)) == 3
    assert set(found) == set(ids)
    demo = client.get(f"/api/v1/market/{endpoint}", params={
        "from_city": city, "show_demo": "true", "limit": 1,
    }).json()
    assert demo["total"] == 4


@pytest.mark.parametrize("kind,endpoint,key", [("cargo", "cargos", "cargos"), ("trip", "trips", "trips")])
def test_first_page_can_skip_expensive_full_count(kind, endpoint, key):
    city = "FastPage" + uuid.uuid4().hex[:10]
    expected = _seed(kind, city=city, country="KZ", amount=100, currency="KZT", day="2099-10-20")
    response = client.get(f"/api/v1/market/{endpoint}", params={
        "from_city": city, "limit": 1, "include_count": "false",
    })
    assert response.status_code == 200, response.text
    payload = response.json()
    assert payload["total"] is None
    assert payload["page_count"] == 1
    assert payload["has_more"] is False
    assert [row["id"] for row in payload[key]] == [expected]

@pytest.mark.parametrize("kind,endpoint", [("cargo", "cargos"), ("trip", "trips")])
def test_original_publication_order_is_not_changed_by_renewal(kind, endpoint):
    city = "Дата" + uuid.uuid4().hex[:10]
    older = _seed(kind, city=city, country="KZ", amount=1, currency="USD", day="2099-10-20")
    newer = _seed(kind, city=city, country="KZ", amount=1, currency="USD", day="2099-10-20")
    unknown = _seed(kind, city=city, country="KZ", amount=1, currency="USD", day="2099-10-20")
    with get_conn() as c:
        c.execute(f"UPDATE {endpoint} SET original_published_at=?,published_at=? WHERE id=?", ("2026-10-10 00:00:00", "2026-10-30 00:00:00", older))
        c.execute(f"UPDATE {endpoint} SET original_published_at=?,published_at=? WHERE id=?", ("2026-10-20 00:00:00", "2026-10-20 00:00:00", newer))
    response = client.get(f"/api/v1/market/{endpoint}", params={"from_city": city})
    assert response.status_code == 200
    items = response.json()[endpoint]
    assert [item["id"] for item in items] == [newer, older, unknown]
    assert items[1]["original_published_at"] == "2026-10-10 00:00:00"
    assert items[2]["original_published_at"] is None

@pytest.mark.parametrize("kind,endpoint,role", [("cargo", "cargos", "client"), ("trip", "trips", "driver")])
def test_new_listing_records_original_publication(kind, endpoint, role):
    as_user("original-" + uuid.uuid4().hex, role=role)
    city = "Публикация" + uuid.uuid4().hex[:10]
    event_field = "pickup_date" if kind == "cargo" else "departure"
    body = {"from_city": city, "to_city": "Астана", event_field: "2099-10-20"}
    if kind == "cargo":
        body["cargo_desc"] = "Обычный груз"
    started_at = datetime.now(timezone.utc).replace(microsecond=0)
    response = client.post(f"/api/v1/market/{endpoint}", json=body)
    assert response.status_code == 200, response.text
    listing_id = response.json()["id"]
    with get_conn() as c:
        row = c.execute(f"SELECT published_at, original_published_at FROM {endpoint} WHERE id=?", (listing_id,)).fetchone()
    original = row["original_published_at"]
    assert original == row["published_at"]
    assert started_at <= datetime.fromisoformat(original).replace(tzinfo=timezone.utc) <= datetime.now(timezone.utc)
    edited = client.patch(f"/api/v1/market/{endpoint}/{listing_id}", json={event_field: "2099-10-22"})
    assert edited.status_code == 200, edited.text
    listing = client.get(f"/api/v1/market/{endpoint}", params={"from_city": city}).json()[endpoint][0]
    assert listing["id"] == listing_id
    assert listing[event_field] == "2099-10-22"
    assert listing["original_published_at"] == original


@pytest.mark.parametrize('kind,endpoint', [('cargo', 'cargos'), ('trip', 'trips')])
@pytest.mark.parametrize('sort_by', ['newest', 'price_asc', 'price_desc'])
def test_cursor_snapshot_pages_exclude_new_arrivals_without_skips(kind, endpoint, sort_by):
    city = 'Курсор' + uuid.uuid4().hex[:10]
    ids = [_seed(kind, city=city, country='KZ', amount=i % 3 + 1, currency='USD', day='2099-10-20') for i in range(65)]
    with get_conn() as c:
        for index, iid in enumerate(ids):
            date = None if index < 35 else '2026-10-20 00:00:00'
            c.execute(f'UPDATE {endpoint} SET original_published_at=? WHERE id=?', (date, iid))
    params = {'from_city': city, 'cursor': 'start', 'limit': 30, 'sort_by': sort_by, 'currency': 'USD'}
    found = []
    cursor = 'start'
    while cursor:
        response = client.get(f'/api/v1/market/{endpoint}', params={**params, 'cursor': cursor})
        assert response.status_code == 200, response.text
        payload = response.json()
        assert payload['cursor_contract'] == 1
        found.extend(item['id'] for item in payload[endpoint])
        cursor = payload['next_cursor']
        if len(found) == 30:
            _seed(kind, city=city, country='KZ', amount=1, currency='USD', day='2099-10-20')
        assert len(found) <= 65
    assert len(found) == len(set(found)) == 65
    assert set(found) == set(ids)

@pytest.mark.parametrize('endpoint', ['cargos', 'trips'])
def test_cursor_rejects_invalid_or_changed_filters(endpoint):
    malformed = client.get(f'/api/v1/market/{endpoint}', params={'cursor': 'not-a-valid-token'})
    assert malformed.status_code == 422
    city = 'Проверка' + uuid.uuid4().hex[:10]
    kind = 'cargo' if endpoint == 'cargos' else 'trip'
    for i in range(2):
        _seed(kind, city=city, country='KZ', amount=i, currency='USD', day='2099-10-20')
    first = client.get(f'/api/v1/market/{endpoint}', params={'cursor':'start', 'limit':1, 'from_city':city}).json()
    assert first['next_cursor']
    mismatch = client.get(f'/api/v1/market/{endpoint}', params={'cursor':first['next_cursor'], 'limit':1, 'from_city':'другой'})
    assert mismatch.status_code == 422


@pytest.fixture
def schema_only_publication_dates(monkeypatch):
    # Проверяем миграцию отдельно от обслуживания, которое может продлить
    # старую активную запись по created_at при каждом get_conn().
    from database import db

    monkeypatch.setattr(db, "_maybe_expire_marketplace", lambda _conn: None)


@pytest.mark.parametrize("kind,endpoint", [("cargo", "cargos"), ("trip", "trips")])
def test_schema_init_does_not_fill_unknown_publication_dates(kind, endpoint, schema_only_publication_dates):
    iid = _seed(kind, city="Неизвестно", country="KZ", amount=1, currency="USD", day="2099-10-20")
    with get_conn() as c:
        c.execute(f"UPDATE {endpoint} SET published_at=NULL,original_published_at=NULL WHERE id=?", (iid,))
    marketplace._init()
    with get_conn() as c:
        row = c.execute(f"SELECT published_at,original_published_at FROM {endpoint} WHERE id=?", (iid,)).fetchone()
        assert tuple(row) == (None, None)

@pytest.mark.parametrize("kind,endpoint", [("cargo", "cargos"), ("trip", "trips")])
def test_legacy_renewal_keeps_original_publication_unknown(kind, endpoint, monkeypatch):
    from database import db
    from services import bid_expiry, owned_publication_periods

    monkeypatch.setattr(db, "_maybe_expire_marketplace", lambda _conn: None)
    monkeypatch.setattr(owned_publication_periods, "is_enabled", lambda _conn: False)
    iid = _seed(kind, city="Проверка-" + uuid.uuid4().hex, country="KZ",
                amount=1, currency="USD", day="2099-10-20")
    with get_conn() as conn:
        conn.execute(f"UPDATE {endpoint} SET published_at=NULL, original_published_at=NULL WHERE id=?", (iid,))
        bid_expiry._expire_with_conn(conn, datetime(2026, 12, 17, 12))
        row = conn.execute(
            f"SELECT published_at, original_published_at, created_at, status FROM {endpoint} WHERE id=?", (iid,)
        ).fetchone()
    assert tuple(row) == ("2026-12-14T00:00:00.000000Z", None, "2026-10-15 00:00:00", "active")


@pytest.mark.parametrize("endpoint", ["cargos", "trips"])
def test_empty_feed_has_no_rows_from_other_tests(endpoint):
    # Первый тест этого модуля создаёт записи в Оше для обеих ролей.
    response = client.get(f"/api/v1/market/{endpoint}", params={"from_city": "Ош", "limit": 1})
    assert response.status_code == 200, response.text
    payload = response.json()
    assert payload[endpoint] == []
    assert payload["total"] == 0
    assert payload["has_more"] is False
