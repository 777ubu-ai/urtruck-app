"""Публичные списки production для изолированного TEST без передачи сессий."""
import json
import os
import re
import sqlite3
from datetime import date, datetime, timezone
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlencode, urljoin, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

from fastapi import HTTPException
import config
from services.external_freight_dates import loading_day

_ORIGIN = 'https://urtruck.kz'
_READONLY_ROOT = _ORIGIN + '/api/v1/test-readonly'
_PARAMS = frozenset({'status', 'from_city', 'to_city', 'cargo_type', 'truck_type',
                     'from_country', 'to_country', 'from_point_type', 'to_point_type',
                     'limit', 'offset', 'date_from', 'date_to', 'min_price', 'max_price',
                     'currency', 'sort_by'})
_COMMON = frozenset({'id', 'from_city', 'to_city', 'from_country', 'to_country',
                     'from_point_type', 'from_point_name', 'to_point_type', 'to_point_name',
                     'price', 'currency', 'status', 'created_at', 'published_at', 'original_published_at'})
_FIELDS = {
    'cargos': _COMMON | {'owner_id', 'cargo_desc', 'cargo_type', 'weight_tons', 'volume_m3',
                         'payment_type', 'pickup_date', 'photos', 'bids_count'},
    'trips': _COMMON | {'driver_id', 'driver_name', 'driver_rating', 'driver_reviews_count',
                        'driver_verified', 'transit', 'truck_type', 'capacity_tons',
                        'available_m3', 'departure', 'arrival'},
}
_DETAIL_FIELDS = {
    'cargos': _FIELDS['cargos'] | {'owner_name', 'owner_rating', 'owner_reviews_count',
                                 'owner_verified', 'taken_by', 'updated_at'},
    'trips': _FIELDS['trips'] | {'driver_display_name', 'booked_by', 'vehicle_id', 'updated_at'},
}
_EXTERNAL_FIELDS = frozenset({
    'id', 'kind', 'source_published_at', 'expires_at', 'status', 'origin', 'destination',
    'origin_country', 'destination_country', 'cargo_name', 'body_types', 'weight', 'volume',
    'vehicle_count', 'loading_date', 'ready_text', 'amount', 'currency', 'price_state', 'updated_at',
})


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def _readonly_headers(role=None):
    token = os.getenv('URTRUCK_TEST_READONLY_TOKEN', '')
    if not token or len(token) > 512:
        raise HTTPException(status_code=503, detail='test_public_market_credential_unavailable')
    headers = {'Accept': 'application/json', 'Authorization': 'Bearer ' + token}
    if role:
        headers['X-UrTruck-Readonly-Role'] = role
    return headers


def _source_get(path, params=None, role=None):
    suffix = ('?' + urlencode(params, doseq=True)) if params else ''
    request = Request(_READONLY_ROOT + path + suffix,
                      headers=_readonly_headers(role), method='GET')
    # Внешняя страница может содержать до 100 оригинальных текстов по 20 000
    # символов. Сохраняем ограничение для остальных маршрутов; для неё размер
    # ограничен отдельно, чтобы многоязычный UTF-8 не превращал страницу в 503.
    max_bytes = 12_000_000 if path == '/external-freight' else 2_000_000
    with build_opener(_NoRedirect()).open(request, timeout=5) as response:
        raw = response.read(max_bytes + 1)
    if len(raw) > max_bytes:
        raise ValueError('response_too_large')
    return json.loads(raw)


def _local_user_id(authorization):
    if not isinstance(authorization, str) or not authorization.startswith('Bearer '):
        raise HTTPException(status_code=401, detail='test_public_market_auth_required')
    from database import registration_dal
    user_id = registration_dal.get_driver_by_token(authorization[7:])
    if not user_id:
        raise HTTPException(status_code=401, detail='test_public_market_auth_required')
    return str(user_id)


def _market_favorites(kind, authorization):
    item_type = 'cargo' if kind == 'cargos' else 'trip'
    user_id = _local_user_id(authorization)
    from database.db import get_conn
    try:
        with get_conn() as connection:
            rows = connection.execute(
                'SELECT item_id,created_at FROM favorites WHERE user_id=? AND item_type=? ORDER BY created_at DESC,item_id DESC LIMIT 500',
                (user_id, item_type),
            ).fetchall()
    except sqlite3.Error as exc:
        raise HTTPException(status_code=503, detail='test_public_market_saved_unavailable') from exc
    result = []
    for row in rows:
        try:
            card = fetch_detail(kind, str(row['item_id']))
        except HTTPException as exc:
            if exc.status_code != 404:
                raise
            card = {'id': str(row['item_id']), 'status': 'unavailable'}
        card['saved'] = True
        card['_saved_at'] = row['created_at']
        result.append(card)
    return result


def _date_value(value):
    if not value:
        return None
    try:
        return date.fromisoformat(str(value)[:10])
    except ValueError:
        try:
            return datetime.strptime(str(value)[:10], '%d.%m.%Y').date()
        except ValueError:
            return None


def _saved_market_matches(kind, card, params):
    if card.get('status') not in (None, '', 'active'):
        return False
    for parameter, fields in (
        ('from_city', ('from_city',)), ('to_city', ('to_city',)),
        ('cargo_type', ('cargo_type', 'cargo_desc')),
        ('truck_type', ('truck_type',)), ('from_country', ('from_country',)),
        ('to_country', ('to_country',)), ('from_point_type', ('from_point_type',)),
        ('to_point_type', ('to_point_type',)),
    ):
        wanted = str(params.get(parameter) or '').strip().casefold()
        if wanted and not any(wanted in str(card.get(field) or '').casefold() for field in fields):
            return False
    currency = str(params.get('currency') or '').strip().upper()
    if currency and str(card.get('currency') or '').upper() != currency:
        return False
    price = card.get('price')
    if params.get('min_price') is not None and (price is None or float(price) < float(params['min_price'])):
        return False
    if params.get('max_price') is not None and (price is None or float(price) > float(params['max_price'])):
        return False
    date_field = 'pickup_date' if kind == 'cargos' else 'departure'
    actual_date = _date_value(card.get(date_field))
    date_from, date_to = _date_value(params.get('date_from')), _date_value(params.get('date_to'))
    if date_from and (not actual_date or actual_date < date_from):
        return False
    if date_to and (not actual_date or actual_date > date_to):
        return False
    return True


def _fetch_saved_market(kind, params):
    cards = [card for card in _market_favorites(kind, params.get('authorization'))
             if _saved_market_matches(kind, card, params)]
    sort = params.get('sort_by') or 'newest'
    if sort == 'price_asc':
        cards.sort(key=lambda card: (float(card.get('price') or 0), str(card.get('published_at') or ''), card['id']))
    elif sort == 'price_desc':
        cards.sort(key=lambda card: (-float(card.get('price') or 0), str(card.get('published_at') or ''), card['id']))
    else:
        cards.sort(key=lambda card: (str(card.get('created_at') or ''), card['id']), reverse=True)
    total = len(cards)
    limit = max(1, min(int(params.get('limit') or 50), 200))
    offset = max(0, int(params.get('offset') or 0))
    page = cards[offset:offset + limit]
    result = []
    for card in page:
        card.pop('_saved_at', None)
        if not any(key in card for key in ('from_city', 'to_city', 'cargo_desc', 'driver_name')):
            try:
                live = fetch_detail(kind, card['id'])
                live['saved'] = True
                card = live
            except HTTPException as exc:
                if exc.status_code != 404:
                    raise
                card['status'] = 'unavailable'
        result.append(card)
    next_offset = offset + limit if offset + limit < total else None
    return {kind: result, 'total': total, 'next_offset': next_offset, 'page_count': len(result),
            'has_more': next_offset is not None, 'search_contract': 1,
            'data_source_id': 'test-local-bookmarks'}


def enabled():
    if os.getenv('URTRUCK_TEST_PUBLIC_MARKET', '').lower() != 'true':
        return False
    if config.URTRUCK_ENV not in {'test', 'qa', 'qa2', 'staging'}:
        raise RuntimeError('test_public_market_forbidden_environment')
    return True


def _public_card(card, fields):
    if not isinstance(card, dict) or not isinstance(card.get('id'), str):
        raise ValueError('invalid_card')
    item = {key: value for key, value in card.items() if key in fields}
    if 'photos' in item:
        if not isinstance(item['photos'], list):
            raise ValueError('invalid_photos')
        photos = []
        for photo in item['photos']:
            if not isinstance(photo, str):
                raise ValueError('invalid_photo')
            resolved = urljoin(_ORIGIN + '/', photo)
            if urlsplit(resolved).scheme != 'https':
                raise ValueError('invalid_photo_scheme')
            photos.append(resolved)
        item['photos'] = photos
    return item


def fetch_detail(kind, item_id):
    if kind not in _FIELDS or not isinstance(item_id, str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,200}', item_id):
        raise HTTPException(status_code=404, detail='test_public_market_item_not_found')
    try:
        payload = _source_get(f'/market/{kind}/{quote(item_id, safe="")}')
        if not isinstance(payload, dict) or payload.get('data_source_id') != 'production-public-market-v1':
            raise ValueError('invalid_response')
        item = _public_card(payload.get('item'), _DETAIL_FIELDS[kind])
        if item['id'] != item_id:
            raise ValueError('unexpected_item_id')
        return item
    except HTTPError as exc:
        if exc.code == 404:
            raise HTTPException(status_code=404, detail='test_public_market_item_not_found') from exc
        raise HTTPException(status_code=503, detail='test_public_market_source_unavailable') from exc
    except (URLError, TimeoutError, ValueError, TypeError, OSError) as exc:
        raise HTTPException(status_code=503, detail='test_public_market_source_unavailable') from exc


def fetch_list(kind, params):
    if kind not in _FIELDS:
        raise ValueError('invalid_market_kind')
    if params.get('saved_only'):
        return _fetch_saved_market(kind, params)
    if params.get('show_demo'):
        raise HTTPException(status_code=422, detail='test_public_market_demo_forbidden')
    query = {key: value for key, value in params.items()
             if key in _PARAMS and value is not None and value != ''}
    if 'limit' in query:
        query['limit'] = max(1, min(int(query['limit']), 100))
    try:
        payload = _source_get(f'/market/{kind}', query)
        if not isinstance(payload, dict) or payload.get('data_source_id') != 'production-public-market-v1':
            raise ValueError('invalid_response')
        if not isinstance(payload, dict) or not isinstance(payload.get(kind), list):
            raise ValueError('invalid_response')
        cards = [_public_card(card, _FIELDS[kind]) for card in payload[kind]]
        result = {key: payload[key] for key in ('total', 'next_offset', 'page_count',
                                                'has_more', 'search_contract', 'data_source_id',
                                                'api_commit_sha', 'served_at') if key in payload}
        result[kind] = cards
        result['matching_total'] = result.get('total')
        return result
    except (HTTPError, URLError, TimeoutError, ValueError, TypeError, OSError) as exc:
        raise HTTPException(status_code=503, detail='test_public_market_source_unavailable') from exc


def _external_role(kind):
    if kind == 'cargo':
        return 'driver'
    if kind == 'vehicle':
        return 'client'
    raise ValueError('invalid_external_market_kind')


def fetch_external_count(kind, include_carriers=False):
    try:
        payload = _source_get('/external-freight/count', {'include_carriers': str(bool(include_carriers)).lower()}, role=_external_role(kind))
        if not isinstance(payload, dict) or payload.get('data_source_id') != 'production-public-market-v1':
            raise ValueError('invalid_response')
        if payload.get('kind') != kind or not isinstance(payload.get('count'), int):
            raise ValueError('invalid_count')
        if include_carriers and kind == 'vehicle' and payload.get('carrier_count', 0) == 0:
            from services.carrier_directory import list_contacts
            carrier_count = list_contacts(limit=1)['total']
            payload = {**payload, 'count': payload['count'] + carrier_count, 'carrier_count': carrier_count}
        return payload
    except (HTTPError, URLError, TimeoutError, ValueError, TypeError, OSError) as exc:
        raise HTTPException(status_code=503, detail='test_public_market_source_unavailable') from exc


def fetch_external_detail(kind, item_id):
    if kind not in {'cargo', 'vehicle'} or not isinstance(item_id, str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,200}', item_id):
        raise HTTPException(status_code=404, detail='test_public_market_item_not_found')
    try:
        payload = _source_get(f'/external-freight/items/{quote(item_id, safe="")}', role=_external_role(kind))
        if not isinstance(payload, dict) or payload.get('data_source_id') != 'production-public-market-v1':
            raise ValueError('invalid_response')
        item = payload.get('item')
        if not isinstance(item, dict) or item.get('id') != item_id or item.get('kind') != kind:
            raise ValueError('invalid_card')
        return item
    except HTTPError as exc:
        if exc.code == 404:
            raise HTTPException(status_code=404, detail='test_public_market_item_not_found') from exc
        raise HTTPException(status_code=503, detail='test_public_market_source_unavailable') from exc
    except (URLError, TimeoutError, ValueError, TypeError, OSError) as exc:
        raise HTTPException(status_code=503, detail='test_public_market_source_unavailable') from exc


def _external_favorite_type(kind):
    return 'external_' + kind


def _external_favorites(owner_id, kind):
    from database.db import get_conn
    with get_conn() as connection:
        rows = connection.execute(
            'SELECT item_id,created_at FROM favorites WHERE user_id=? AND item_type=? ORDER BY created_at DESC,item_id DESC LIMIT 500',
            (str(owner_id), _external_favorite_type(kind)),
        ).fetchall()
    cards = []
    for row in rows:
        try:
            card = fetch_external_detail(kind, str(row['item_id']))
        except HTTPException as exc:
            if exc.status_code != 404:
                raise
            card = {'id': str(row['item_id']), 'kind': kind, 'status': 'unavailable'}
        card.update({'saved': True, '_saved_at': row['created_at']})
        cards.append(card)
    return cards


def _legacy_bookmark_rows(legacy):
    # CROSS JOIN фиксирует малую таблицу закладок внешним циклом: иначе
    # SQLite может перебирать миллионы карточек старого источника.
    return legacy.execute(
        'SELECT b.owner_id,b.item_id,i.kind FROM external_freight_bookmarks b '
        'CROSS JOIN external_freight_items i ON i.id=b.item_id '
        "WHERE i.kind IN ('cargo','vehicle')"
    ).fetchall()


def _migrate_legacy_external_bookmarks():
    """Переносит только ID старых закладок из локальной QA-БД, без карточек ленты."""
    from database.db import get_conn as get_user_db
    from database.external_freight_connection import database_path
    from pathlib import Path
    import sqlite3

    legacy_path = database_path()
    if not legacy_path.is_file():
        return
    with get_user_db() as user_db:
        user_db.execute('CREATE TABLE IF NOT EXISTS test_public_market_state (key TEXT PRIMARY KEY,value TEXT NOT NULL)')
        if user_db.execute("SELECT 1 FROM test_public_market_state WHERE key='external_bookmarks_migrated'").fetchone():
            return
        try:
            with sqlite3.connect(legacy_path.as_uri() + '?mode=ro', uri=True, timeout=3) as legacy:
                tables = {row[0] for row in legacy.execute("SELECT name FROM sqlite_master WHERE type='table'")}
                if {'external_freight_bookmarks', 'external_freight_items'} <= tables:
                    rows = _legacy_bookmark_rows(legacy)
                else:
                    rows = []
        except sqlite3.Error as exc:
            raise HTTPException(status_code=503, detail='test_public_market_saved_unavailable') from exc
        for owner_id, item_id, kind in rows:
            item_data = json.dumps({'id': str(item_id), 'kind': kind}, separators=(',', ':'))
            user_db.execute(
                'INSERT OR IGNORE INTO favorites(user_id,item_type,item_id,item_data) VALUES(?,?,?,?)',
                (str(owner_id), _external_favorite_type(kind), str(item_id), item_data),
            )
        user_db.execute("INSERT OR IGNORE INTO test_public_market_state(key,value) VALUES('external_bookmarks_migrated','1')")


def _external_matches(card, params):
    for parameter, field in (('origin', 'origin'), ('destination', 'destination'),
                             ('origin_country', 'origin_country'), ('destination_country', 'destination_country'),
                             ('body_query', ('cargo_name', 'ready_text', 'origin', 'destination'))):
        wanted = str(params.get(parameter) or '').strip().casefold()
        fields = field if isinstance(field, tuple) else (field,)
        if wanted and not any(wanted in str(card.get(name) or '').casefold() for name in fields):
            return False
    if params.get('body_type') and params['body_type'] not in (card.get('body_types') or []):
        return False
    currency = str(params.get('currency') or '').upper()
    if currency and str(card.get('currency') or '').upper() != currency:
        return False
    if params.get('min_price') is not None and (card.get('amount') is None or float(card['amount']) < float(params['min_price'])):
        return False
    if params.get('max_price') is not None and (card.get('amount') is None or float(card['amount']) > float(params['max_price'])):
        return False
    actual = _date_value(card.get('source_published_at'))
    start, end = _date_value(params.get('published_from')), _date_value(params.get('published_to'))
    if start and (not actual or actual < start):
        return False
    if end and (not actual or actual > end):
        return False
    loading_from, loading_to = params.get('loading_from'), params.get('loading_to')
    if loading_from or loading_to:
        day = loading_day(card.get('loading_date'))
        if not day or (loading_from and day < loading_from) or (loading_to and day > loading_to):
            return False
    return True


def _saved_external_list(kind, params, owner_id):
    if not owner_id:
        raise HTTPException(status_code=401, detail='test_public_market_auth_required')
    _migrate_legacy_external_bookmarks()
    cards = [card for card in _external_favorites(owner_id, kind) if _external_matches(card, params)]
    sort = params.get('sort') or 'newest'
    loading_range = {'from': params.get('loading_from'), 'to': params.get('loading_to')}
    has_loading_range = any(loading_range.values())
    if sort == 'price_asc':
        cards.sort(key=lambda card: (float(card.get('amount') or 0), card.get('source_published_at') or '', card['id']))
    elif sort == 'price_desc':
        cards.sort(key=lambda card: (-float(card.get('amount') or 0), card.get('source_published_at') or '', card['id']))
    else:
        cards.sort(key=lambda card: (str(card.get('source_published_at') or card.get('_saved_at') or ''), card['id']), reverse=True)
    total = len(cards)
    limit = max(1, min(int(params.get('limit') or 30), 100))
    cursor = params.get('cursor')
    offset = 0
    if cursor:
        try:
            import base64
            decoded = json.loads(base64.urlsafe_b64decode(str(cursor) + '==').decode())
            if (decoded.get('kind') != kind or decoded.get('owner_id') != str(owner_id)
                    or not isinstance(decoded.get('offset'), int)
                    or decoded.get('loading_range') != (loading_range if has_loading_range else None)):
                raise ValueError
            offset = max(0, min(decoded['offset'], 500))
        except Exception as exc:
            raise HTTPException(status_code=422, detail='invalid_cursor') from exc
    page = cards[offset:offset + limit]
    items = []
    for card in page:
        card.pop('_saved_at', None)
        items.append(card)
    next_cursor = None
    if offset + limit < total:
        import base64
        next_cursor = base64.urlsafe_b64encode(json.dumps(
            {'kind': kind, 'owner_id': str(owner_id), 'offset': offset + limit,
             **({'loading_range': loading_range} if has_loading_range else {})}, separators=(',', ':')
        ).encode()).decode().rstrip('=')
    return {'kind': kind, 'items': items, 'total': total, 'next_cursor': next_cursor,
            'has_more': bool(next_cursor), 'source': 'test-local-bookmarks',
            **({'loading_range': loading_range} if has_loading_range else {})}


def fetch_external_list(kind, params, owner_id=None):
    if kind not in {'cargo', 'vehicle'}:
        raise HTTPException(status_code=422, detail='invalid_external_market_kind')
    if params.get('saved_only'):
        return _saved_external_list(kind, params, owner_id)
    _migrate_legacy_external_bookmarks()
    query = {key: params[key] for key in (
        'origin', 'destination', 'origin_country', 'destination_country', 'body_type', 'body_query',
        'published_from', 'published_to', 'loading_from', 'loading_to',
        'currency', 'min_price', 'max_price', 'sort', 'limit', 'cursor', 'include_carriers',
    ) if params.get(key) not in (None, '')}
    unfiltered = query.keys() <= {'limit', 'cursor', 'sort', 'include_carriers'}
    requested_carriers = query.pop('include_carriers', False)
    include_carriers = (kind == 'vehicle' and requested_carriers
                        and unfiltered and query.get('sort', 'newest') == 'newest')
    if include_carriers:
        query['include_carriers'] = True
    try:
        try:
            payload = _source_get('/external-freight', query, role=_external_role(kind))
        except HTTPError as exc:
            if not include_carriers or exc.code != 422:
                raise
            with exc:
                error = json.loads(exc.read(4096))
            # Старый источник отклоняет каталог. Берём предложения из того же
            # источника и добавляем только опубликованный тестовый каталог.
            if error.get('detail') != 'readonly_public_list_only':
                raise
            from services.carrier_directory import append_contacts, list_contacts
            cursor = query.get('cursor')
            limit = params.get('limit') or 30
            counts = fetch_external_count(kind, include_carriers=True)
            if cursor and cursor.startswith('carrier:'):
                if not cursor[8:].isdigit() or len(cursor) > 30:
                    raise HTTPException(status_code=422, detail='invalid_directory_cursor')
                page = list_contacts(cursor=int(cursor[8:]), limit=limit)
                next_cursor = page['next_cursor']
                payload = {**counts, 'items': page['items'],
                           'next_cursor': f'carrier:{next_cursor}' if next_cursor is not None else None}
            else:
                offer_query = {key: value for key, value in query.items() if key != 'include_carriers'}
                payload = append_contacts(_source_get('/external-freight', offer_query, role='client'), limit=limit)
            payload = {**payload, 'total': counts['count'], 'has_more': bool(payload.get('next_cursor'))}
        if not isinstance(payload, dict) or payload.get('data_source_id') != 'production-public-market-v1' or payload.get('kind') != kind or not isinstance(payload.get('items'), list):
            raise ValueError('invalid_response')
        loading_range = {'from': query.get('loading_from'), 'to': query.get('loading_to')}
        if any(loading_range.values()) and payload.get('loading_range') != loading_range:
            raise HTTPException(status_code=503, detail='test_public_market_loading_filter_unavailable')
        cards = []
        saved_ids = set()
        if owner_id:
            from database.db import get_conn
            with get_conn() as connection:
                rows = connection.execute(
                    'SELECT item_id FROM favorites WHERE user_id=? AND item_type=?',
                    (str(owner_id), _external_favorite_type(kind)),
                ).fetchall()
            saved_ids = {str(row['item_id']) for row in rows}
        for item in payload['items']:
            allowed_kind = item.get('kind') == kind if isinstance(item, dict) else False
            carrier = isinstance(item, dict) and kind == 'vehicle' and include_carriers and item.get('kind') == 'carrier_contact'
            if not isinstance(item, dict) or not (allowed_kind or carrier) or not isinstance(item.get('id'), str):
                raise ValueError('invalid_card')
            cards.append(item if carrier else {**item, 'saved': item['id'] in saved_ids})
        result = {key: payload[key] for key in (
            'kind', 'total', 'next_cursor', 'has_more', 'snapshot_at', 'sort_applied', 'price_sort_available',
            'price_currencies', 'sort_error', 'data_source_id', 'api_commit_sha', 'served_at', 'loading_range',
        ) if key in payload}
        if 'total' not in result and unfiltered and query.get('sort', 'newest') == 'newest':
            # Прежний источник не возвращает total в списке. Его отдельный
            # счётчик относится ко всей выдаче этой роли без фильтров.
            try:
                result['total'] = fetch_external_count(kind, include_carriers=include_carriers)['count']
            except HTTPException as exc:
                if exc.status_code != 503:
                    raise
        result['items'] = cards
        return result
    except HTTPException:
        raise
    except (HTTPError, URLError, TimeoutError, ValueError, TypeError, OSError) as exc:
        raise HTTPException(status_code=503, detail='test_public_market_source_unavailable') from exc


def fetch_carrier_directory(query, cursor, limit):
    try:
        payload = _source_get('/external-freight/directory', {'query': query, 'cursor': cursor, 'limit': limit}, role='client')
        if not isinstance(payload, dict) or payload.get('data_source_id') != 'production-public-market-v1' or not isinstance(payload.get('items'), list):
            raise ValueError('invalid_response')
        if any(not isinstance(item, dict) or item.get('kind') != 'carrier_contact' for item in payload['items']):
            raise ValueError('invalid_card')
        return payload
    except (HTTPError, URLError, TimeoutError, ValueError, TypeError, OSError) as exc:
        raise HTTPException(status_code=503, detail='test_public_market_source_unavailable') from exc


def set_external_bookmark(owner_id, item_id, kind, saved):
    from database.db import get_conn
    _migrate_legacy_external_bookmarks()
    item_type = _external_favorite_type(kind)
    if saved:
        item = fetch_external_detail(kind, item_id)
        if item.get('status') != 'active':
            raise HTTPException(status_code=404, detail='test_public_market_item_not_found')
        payload = json.dumps(item, ensure_ascii=False, separators=(',', ':'))
        with get_conn() as connection:
            connection.execute(
                'INSERT OR IGNORE INTO favorites(user_id,item_type,item_id,item_data) VALUES(?,?,?,?)',
                (str(owner_id), item_type, item_id, payload),
            )
    else:
        with get_conn() as connection:
            connection.execute('DELETE FROM favorites WHERE user_id=? AND item_type=? AND item_id=?',
                               (str(owner_id), item_type, item_id))
    return {'id': item_id, 'kind': kind, 'saved': bool(saved)}


def external_bookmark_saved(owner_id, item_id, kind):
    _migrate_legacy_external_bookmarks()
    from database.db import get_conn
    with get_conn() as connection:
        row = connection.execute(
            'SELECT 1 FROM favorites WHERE user_id=? AND item_type=? AND item_id=?',
            (str(owner_id), _external_favorite_type(kind), str(item_id)),
        ).fetchone()
    return bool(row)
