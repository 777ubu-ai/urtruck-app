import sqlite3
from contextlib import contextmanager

from cgr import queue_watch


def test_migration_preserves_legacy_watch_and_supports_per_booking_remove(monkeypatch):
    db = sqlite3.connect(":memory:")
    db.row_factory = sqlite3.Row
    db.execute("""CREATE TABLE queue_watches (
        user_id TEXT NOT NULL, plate TEXT NOT NULL, last_status TEXT,
        checkpoint TEXT, queue_datetime TEXT, created_at TEXT, updated_at TEXT,
        PRIMARY KEY(user_id, plate)
    )""")
    db.execute("INSERT INTO queue_watches VALUES ('u1','335BUL05','called',NULL,NULL,'old','old')")
    db.commit()

    @contextmanager
    def conn():
        yield db

    monkeypatch.setattr(queue_watch, "get_conn", conn)
    queue_watch.init_schema()
    assert queue_watch.add_watch("u1", "335BUL05", "Нур Жолы - Хоргос", "07.01.2027 16:00-17:00")
    assert queue_watch.add_watch("u1", "335BUL05", "Достык - Алашанькоу", "09.01.2027 10:00-11:00")
    watches = queue_watch.list_watches("u1")
    assert len(watches) == 3  # old unowned subscription retained, plus two explicit bookings

    queue_watch.remove_watch("u1", "335BUL05", "Нур Жолы - Хоргос", "07.01.2027 16:00-17:00")
    remaining = queue_watch.list_watches("u1")
    assert len(remaining) == 2
    assert {row["queue_datetime"] for row in remaining} == {None, "09.01.2027 10:00-11:00"}
