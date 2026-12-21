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
    assert client.post('/borders/watch/plate-only', json={'plate': '123ABC01'}).status_code == 200
    assert client.post('/borders/watch/plate-only', json={'plate': '1'}).status_code == 400
    assert client.post('/borders/watch/plate-only', json={'plate': '123ABC01', 'checkpoint': 'Бахты'}).status_code == 400
    assert queue_watch.add_watch('driver-a', '123ABC01', 'Бахты', '2026-12-25 10:00')
    assert client.delete('/borders/watch/plate-only', params={'plate': '123ABC01'}).status_code == 200
    assert [x['checkpoint'] for x in queue_watch.list_watches('driver-a')] == ['Бахты']
    app.dependency_overrides.clear()
    assert client.delete('/borders/watch/plate-only', params={'plate': '123ABC01'}).status_code == 401
