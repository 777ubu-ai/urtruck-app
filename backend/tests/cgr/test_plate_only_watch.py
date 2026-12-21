import sqlite3
from contextlib import contextmanager

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.borders import _current_user_id, borders_router
from cgr import queue_watch


@pytest.fixture
def watches(monkeypatch):
    db = sqlite3.connect(':memory:', check_same_thread=False)
    db.row_factory = sqlite3.Row

    @contextmanager
    def conn():
        yield db

    monkeypatch.setattr(queue_watch, 'get_conn', conn)
    queue_watch.init_schema()
    yield db
    db.close()


def test_plate_only_removal_preserves_booking_and_other_account(watches):
    assert queue_watch.add_watch('driver-a', '123ABC01')
    assert queue_watch.add_watch('driver-a', '123ABC01', 'Бахты', '2026-12-25 10:00')
    assert queue_watch.add_watch('driver-a', '123ABC01', 'Достык', '2026-12-26 11:00', notify_status=False)
    assert queue_watch.add_watch('driver-b', '123ABC01')
    assert queue_watch.add_watch('driver-a', '456DEF02')

    assert queue_watch.remove_plate_only_watch('driver-a', '123ABC01')
    own = queue_watch.list_watches('driver-a')
    assert {(x['plate'], x['checkpoint'], x['notify_status']) for x in own} == {
        ('123ABC01', 'Бахты', 1), ('123ABC01', 'Достык', 0), ('456DEF02', None, 1)
    }
    assert len(queue_watch.list_watches('driver-b')) == 1
    assert queue_watch.remove_plate_only_watch('driver-a', '123ABC01')
    assert len(queue_watch.list_watches('driver-a')) == 3
    assert not queue_watch.remove_plate_only_watch('driver-a', '1')


def test_plate_only_endpoints_require_auth_and_preserve_booking(watches):
    app = FastAPI()
    app.include_router(borders_router, prefix='/borders')
    client = TestClient(app)
    assert client.post('/borders/watch/plate-only', json={'plate': '123ABC01'}).status_code == 401
    app.dependency_overrides[_current_user_id] = lambda: 'driver-a'
    created = client.post('/borders/watch/plate-only', json={'plate': '123ABC01'})
    assert created.status_code == 200
    assert [(x['plate'], x['checkpoint']) for x in created.json()['watches']] == [('123ABC01', None)]
    assert client.post('/borders/watch/plate-only', json={'plate': '1'}).status_code == 400
    assert client.post('/borders/watch/plate-only', json={'plate': '123ABC01', 'checkpoint': 'Бахты'}).status_code == 400
    assert queue_watch.add_watch('driver-a', '123ABC01', 'Бахты', '2026-12-25 10:00')
    deleted = client.delete('/borders/watch/plate-only', params={'plate': '123ABC01'})
    assert deleted.status_code == 200
    assert [x['checkpoint'] for x in deleted.json()['watches']] == ['Бахты']
    assert [x['checkpoint'] for x in queue_watch.list_watches('driver-a')] == ['Бахты']
    app.dependency_overrides.clear()
    assert client.delete('/borders/watch/plate-only', params={'plate': '123ABC01'}).status_code == 401


def test_plate_and_booking_watch_use_same_notification_identity(watches, monkeypatch):
    import asyncio
    from unittest.mock import AsyncMock
    import api.notifications
    import api.push
    from cgr import booking_service
    from cgr.settings import cgr_settings
    from services import push_gateway, push_i18n

    item = {'checkpoint': 'Бахты', 'queue_datetime': '2026-12-25 10:00', 'status': 'called'}
    assert queue_watch.add_watch('driver-a', '123ABC01')
    assert queue_watch.add_watch('driver-a', '123ABC01', item['checkpoint'], item['queue_datetime'])
    monkeypatch.setattr(cgr_settings, 'feature_enabled', True)
    monkeypatch.setattr(booking_service, 'lookup_by_plate', AsyncMock(return_value={'found': True, 'bookings': [item], 'window_pages_complete': True, 'filters_verified': True}))
    monkeypatch.setattr(queue_watch, 'sync_confirmed_reminder_status', lambda *args: 0)
    monkeypatch.setattr(push_gateway, 'get_recipient_locale', lambda user: 'RU')
    monkeypatch.setattr(push_i18n, 'push_text', lambda *args, **kwargs: ('title', 'body'))
    sent_keys, inbox_keys = [], []
    monkeypatch.setattr(api.push, 'send_to_user', lambda *args, **kwargs: sent_keys.append(kwargs['data']['event_key']))
    monkeypatch.setattr(api.notifications, 'create_notification', lambda *args, **kwargs: inbox_keys.append(kwargs['event_key']))
    result = asyncio.run(queue_watch.check_watches())
    assert result['errors'] == 0
    assert len(sent_keys) == 2 and len(set(sent_keys)) == 1
    assert sent_keys == inbox_keys
    assert all(row['last_status'] == 'called' for row in queue_watch.list_watches('driver-a'))


def test_plate_only_watch_waits_when_registry_search_is_incomplete(watches, monkeypatch):
    import asyncio
    from unittest.mock import AsyncMock
    import api.push
    from cgr import booking_service
    from cgr.settings import cgr_settings

    item = {'checkpoint': 'Бахты', 'queue_datetime': '2026-12-25 10:00', 'status': 'called'}
    assert queue_watch.add_watch('driver-a', '123ABC01')
    monkeypatch.setattr(cgr_settings, 'feature_enabled', True)
    monkeypatch.setattr(booking_service, 'lookup_by_plate', AsyncMock(return_value={
        'found': True, 'bookings': [item], 'window_pages_complete': False, 'filters_verified': True,
    }))
    sent = []
    monkeypatch.setattr(api.push, 'send_to_user', lambda *args, **kwargs: sent.append(kwargs))
    result = asyncio.run(queue_watch.check_watches())
    assert result['unresolved'] == 1 and not sent
    assert queue_watch.list_watches('driver-a')[0]['last_status'] is None


def test_specific_booking_watch_still_notifies_with_partial_registry_search(watches, monkeypatch):
    import asyncio
    from unittest.mock import AsyncMock
    import api.notifications
    import api.push
    from cgr import booking_service
    from cgr.settings import cgr_settings
    from services import push_gateway, push_i18n

    item = {'checkpoint': 'Бахты', 'queue_datetime': '2026-12-25 10:00', 'status': 'called'}
    assert queue_watch.add_watch('driver-a', '123ABC01', item['checkpoint'], item['queue_datetime'])
    monkeypatch.setattr(cgr_settings, 'feature_enabled', True)
    monkeypatch.setattr(booking_service, 'lookup_by_plate', AsyncMock(return_value={
        'found': True, 'bookings': [item], 'window_pages_complete': False, 'filters_verified': True,
    }))
    monkeypatch.setattr(queue_watch, 'sync_confirmed_reminder_status', lambda *args: 0)
    monkeypatch.setattr(push_gateway, 'get_recipient_locale', lambda user: 'RU')
    monkeypatch.setattr(push_i18n, 'push_text', lambda *args, **kwargs: ('title', 'body'))
    sent = []
    monkeypatch.setattr(api.push, 'send_to_user', lambda *args, **kwargs: sent.append(kwargs['data']['event_key']))
    monkeypatch.setattr(api.notifications, 'create_notification', lambda *args, **kwargs: None)
    result = asyncio.run(queue_watch.check_watches())
    assert result['errors'] == 0 and len(sent) == 1
    assert queue_watch.list_watches('driver-a')[0]['last_status'] == 'called'
