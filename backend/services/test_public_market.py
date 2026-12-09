"""Публичные списки production для изолированного TEST без передачи сессий."""
import json
import os
import re
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlencode, urljoin, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

from fastapi import HTTPException
import config

_ORIGIN = 'https://urtruck.kz'
_PARAMS = frozenset({'status', 'from_city', 'to_city', 'cargo_type', 'truck_type',
                     'from_country', 'to_country', 'from_point_type', 'to_point_type',
                     'limit', 'offset', 'date_from', 'date_to', 'min_price', 'max_price',
                     'currency', 'sort_by'})
_COMMON = frozenset({'id', 'from_city', 'to_city', 'from_country', 'to_country',
                     'from_point_type', 'from_point_name', 'to_point_type', 'to_point_name',
                     'price', 'currency', 'status', 'created_at', 'published_at'})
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


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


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
    request = Request(f'{_ORIGIN}/api/v1/market/{kind}/{quote(item_id, safe="")}',
                      headers={'Accept': 'application/json'}, method='GET')
    try:
        with build_opener(_NoRedirect()).open(request, timeout=5) as response:
            raw = response.read(2_000_001)
        if len(raw) > 2_000_000:
            raise ValueError('response_too_large')
        item = _public_card(json.loads(raw), _DETAIL_FIELDS[kind])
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
    # Закладки должны разрешаться локально, а не отправляться с тестовым токеном.
    # Пока этот путь не реализован, запрещаем переключение на старую выдачу.
    if params.get('saved_only'):
        raise HTTPException(status_code=503, detail='test_public_market_saved_unavailable')
    if params.get('show_demo'):
        raise HTTPException(status_code=422, detail='test_public_market_demo_forbidden')
    query = {key: value for key, value in params.items()
             if key in _PARAMS and value is not None and value != ''}
    request = Request(f'{_ORIGIN}/api/v1/market/{kind}?{urlencode(query)}',
                      headers={'Accept': 'application/json'}, method='GET')
    try:
        with build_opener(_NoRedirect()).open(request, timeout=5) as response:
            raw = response.read(2_000_001)
        if len(raw) > 2_000_000:
            raise ValueError('response_too_large')
        payload = json.loads(raw)
        if not isinstance(payload, dict) or not isinstance(payload.get(kind), list):
            raise ValueError('invalid_response')
        cards = [_public_card(card, _FIELDS[kind]) for card in payload[kind]]
        result = {key: payload[key] for key in ('total', 'next_offset', 'page_count',
                                                'has_more', 'search_contract') if key in payload}
        result[kind] = cards
        return result
    except (HTTPError, URLError, TimeoutError, ValueError, TypeError, OSError) as exc:
        raise HTTPException(status_code=503, detail='test_public_market_source_unavailable') from exc
