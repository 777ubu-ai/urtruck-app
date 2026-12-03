import hashlib
import json
import sqlite3

import pytest

from services.external_freight_import_adapter import ExternalFreightFeedAdapter
from services import external_freight_queue_bridge as queue_bridge
from services.external_freight_queue_bridge import PublishedQueueBridge, validate_qa_target

NOW = 1792576800


@pytest.fixture
def bridge(tmp_path, monkeypatch):
    monkeypatch.setenv("EXTERNAL_FREIGHT_IMPORT_ENABLED", "true")
    source = tmp_path / "source.sqlite3"
    with sqlite3.connect(source) as db:
        db.execute("""CREATE TABLE queue(id INTEGER PRIMARY KEY, source_id TEXT,
            source_message INTEGER, source_date REAL, text TEXT, phones TEXT,
            status TEXT, destination_message INTEGER)""")
    calls = []
    def opener(request, timeout):
        records = json.loads(request.data)["records"]
        calls.extend(records)
        class Response:
            status = 200
            def __enter__(self): return self
            def __exit__(self, *args): pass
            def read(self):
                return json.dumps({"results": [{"id": str(i), "result": "created"}
                                              for i in range(1, len(records) + 1)]}).encode()
        return Response()
    adapter = ExternalFreightFeedAdapter(db_path=str(tmp_path / "state.sqlite3"),
        api_url="https://qa2.urtruck.kz", importer_key="test-only",
        opener=opener, clock=lambda: NOW)
    return PublishedQueueBridge(source, adapter), calls


def add(bridge, ident=1, status="published", date=NOW, text=None, destination=None):
    with sqlite3.connect(bridge.source_path) as db:
        db.execute("INSERT INTO queue VALUES(?,?,?,?,?,?,?,?)",
            (ident, "test-source", ident, date,
             text or "Алашанькоу → Ташкент\nНужен тент 22 т\nГруз готов",
             "[]", status, destination if destination is not None else ident))


def test_fresh_queue_skips_old_initial_posts_but_processes_delivered_edits(bridge):
    worker, calls = bridge
    add(worker, 1, date=NOW - 86401)
    add(worker, 2, date=NOW - 86399)
    assert worker.run_once()['scanned'] == 1
    assert [r['source_message_id'] for r in calls] == ['2']
    with sqlite3.connect(worker.source_path) as db:
        db.execute("UPDATE queue SET source_date=?, text=? WHERE id=2",
                   (NOW - 86401, 'Заявка закрыта'))
    result = worker.run_once()
    assert result['scanned'] == 1
    assert len(calls) == 2


def test_distinct_posts_with_same_text_are_both_selected(bridge):
    worker, calls = bridge
    add(worker, 1, text='Груз готов Алматы → Бишкек')
    add(worker, 2, text='Груз готов Алматы → Бишкек')
    assert worker.run_once()['scanned'] == 2
    assert {r['source_message_id'] for r in calls} == {'1', '2'}
    assert worker.run_once()['scanned'] == 0


def test_only_fresh_unseen_published_posts_without_source_mutation(bridge):
    worker, calls = bridge
    for i, status in enumerate(["published", "queued", "sending", "rejected", "uncertain"], 1):
        add(worker, i, status)
    add(worker, 6, date=NOW - 8 * 24 * 3600)
    add(worker, 7, date=NOW + 301)
    add(worker, 8, date=NOW - 29 * 24 * 3600)
    add(worker, 9, date=NOW - 30 * 24 * 3600)
    add(worker, 10, date=NOW - 31 * 24 * 3600)
    before = hashlib.sha256(worker.source_path.read_bytes()).hexdigest()
    result = worker.run_once()
    assert result["scanned"] == result["sent"] == 1
    assert len(calls) == 1
    assert hashlib.sha256(worker.source_path.read_bytes()).hexdigest() == before


def test_published_vehicle_messages_are_selected_before_cargo_backlog(bridge):
    worker, calls = bridge
    for ident in range(1, 56):
        add(worker, ident, text='Нужен тент\nХоргос → Алматы\nГруз готов\n+77000000001')
    for ident in range(56, 61):
        add(worker, ident, text='Есть свободная машина\nАлматы\n123456')
    result = worker.run_once()
    assert result['scanned'] == 50
    selected_ids = {int(item['source_message_id']) for item in calls}
    assert set(range(56, 61)) <= selected_ids


def test_replay_and_late_publication_reconciliation(bridge):
    worker, calls = bridge
    add(worker, 1, status="uncertain", destination=10)
    add(worker, 2, destination=20)
    assert worker.run_once()["sent"] == 1
    with sqlite3.connect(worker.source_path) as db:
        db.execute("UPDATE queue SET status='published' WHERE id=1")
    assert worker.run_once()["sent"] == 1
    assert worker.run_once()["scanned"] == 0
    assert len(calls) == 2
    assert {r["source_message_id"] for r in calls} == {"1", "2"}


def test_network_failure_survives_new_worker_and_preserves_payload(bridge):
    worker, calls = bridge
    add(worker)
    original_opener = worker.adapter.opener
    worker.adapter.opener = lambda *args, **kwargs: (_ for _ in ()).throw(OSError("offline"))
    failed = worker.run_once()
    assert failed["status"] == "retry_scheduled"
    assert failed["error_type"] == "OSError"
    assert worker.adapter.pending_count() == 1
    worker.adapter.opener = original_opener
    worker.adapter.clock = lambda: NOW + 61
    resumed = PublishedQueueBridge(worker.source_path, worker.adapter)
    result = resumed.run_once()
    assert result["scanned"] == 0
    assert result["sent"] == 1
    assert worker.adapter.pending_count() == 0
    assert calls[0]["source_published_at"] == "2026-10-21T10:00:00+00:00"


def test_expired_outbox_record_is_retained_and_not_retried(bridge):
    worker, calls = bridge
    worker.adapter.enqueue({
        "source_id": "old-source", "source_message_id": "expired", "segment_id": "0",
        "source_published_at": "2026-09-19T10:00:00+00:00", "kind": "cargo",
        "status": "active", "original_text": "expired test fixture",
    })
    result = worker.run_once()
    assert result["status"] == "idle"
    assert result["expired_pending"] == 0
    assert result["terminal_expired"] == 1
    assert result["pending"] == 0
    assert worker.adapter.pending_count() == 0
    assert worker.adapter.terminal_expired_count() == 1
    with worker.adapter._connect() as state:
        row = state.execute("SELECT payload,terminal_reason FROM selected_outbox").fetchone()
    assert row is not None and row["terminal_reason"] == "source_retention_expired"
    assert calls == []


def test_outbox_status_counts_use_indexes_limited_to_relevant_rows(bridge):
    worker, _ = bridge
    with worker.adapter._connect() as state:
        payload = json.dumps({"kind": "cargo", "source_published_at": "2026-10-21T10:00:00+00:00"})
        state.executemany("""INSERT INTO selected_outbox
            (source_id,source_message_id,segment_id,payload,delivered_at,terminal_at,terminal_reason)
            VALUES(?,?,?,?,?,?,?)""",
            [("delivered", str(i), "0", payload, "2026-10-21T10:00:00+00:00", None, None)
             for i in range(1000)] +
            [("open", str(i), "0", payload, None, None, None) for i in range(5)] +
            [("expired", str(i), "0", payload, None, "2026-10-21T10:00:00+00:00",
              "source_retention_expired") for i in range(10)])
        state.execute("ANALYZE")
        indexes = {row['name']: row['sql'] for row in state.execute(
            "SELECT name,sql FROM sqlite_master WHERE type='index' AND name LIKE 'ix_selected_outbox_%'")}
        assert 'ix_selected_outbox_open_retention' in indexes
        assert 'ix_selected_outbox_terminal_retention' in indexes
        assert 'ix_selected_outbox_quarantined' in indexes
        assert 'ix_selected_outbox_confirmed' in indexes
        assert 'WHERE delivered_at IS NULL AND quarantined_at IS NULL AND terminal_at IS NULL' in indexes[
            'ix_selected_outbox_open_retention']
        assert "WHERE terminal_reason IN ('source_retention_expired','api_expired')" in indexes[
            'ix_selected_outbox_terminal_retention']
        ready_plan = state.execute("""EXPLAIN QUERY PLAN SELECT count(*) FROM selected_outbox
            WHERE delivered_at IS NULL AND quarantined_at IS NULL AND terminal_at IS NULL""").fetchall()
        terminal_plan = state.execute("""EXPLAIN QUERY PLAN SELECT count(*) FROM selected_outbox
            WHERE terminal_reason IN ('source_retention_expired','api_expired')""").fetchall()
        quarantine_plan = state.execute("""EXPLAIN QUERY PLAN SELECT count(*) FROM selected_outbox
            WHERE quarantined_at IS NOT NULL""").fetchall()
        confirmed_plan = state.execute("""EXPLAIN QUERY PLAN SELECT count(*) FROM selected_outbox
            WHERE active_confirmed_at >= ?""", ('2026-10-21T10:00:00+00:00',)).fetchall()
        state.execute("UPDATE selected_outbox SET quarantined_at='2026-10-21T10:00:00+00:00' WHERE source_id='open' AND source_message_id='0'")
    assert any('ix_selected_outbox_' in row['detail'] for row in ready_plan)
    assert any('ix_selected_outbox_terminal_retention' in row['detail'] for row in terminal_plan)
    assert any('ix_selected_outbox_quarantined' in row['detail'] for row in quarantine_plan)
    assert any('ix_selected_outbox_confirmed' in row['detail'] for row in confirmed_plan)
    assert worker.adapter.quarantined_count() == 1


def test_empty_source_cycle_drains_two_durable_outbox_batches(bridge):
    worker, calls = bridge
    for i in range(120):
        worker.adapter.enqueue({
            "source_id": "backlog", "source_message_id": str(i), "segment_id": "0",
            "source_published_at": "2026-10-21T10:00:00+00:00", "kind": "cargo",
            "status": "active", "origin": "Алашанькоу", "destination": "Ташкент",
            "contacts": ["901234567"], "original_text": f"fixture-{i}",
        })

    # The source queue is empty, but durable outbox work must still run.
    first = worker.run_once()
    assert first["scanned"] == 0
    assert first["sent"] == 100
    assert first["attempted_records"] == 100
    assert first["batches_attempted"] == 2
    assert first["api_request_count"] == 2
    assert first["pending"] == 20
    with worker.adapter._connect() as state:
        assert state.execute("SELECT COUNT(*) FROM selected_outbox WHERE delivered_at IS NOT NULL").fetchone()[0] == 100

    before_calls = len(calls)
    budgeted = worker.adapter.flush_bounded(time_budget_seconds=0.1)
    assert budgeted["status"] == "budget_exhausted"
    assert budgeted["api_request_count"] == 0
    assert len(calls) == before_calls

    second = worker.run_once()
    assert second["scanned"] == 0
    assert second["sent"] == 20
    assert second["api_request_count"] == 1
    assert second["pending"] == 0
    assert len(calls) == 120
    assert len({(row["source_id"], row["source_message_id"], row["segment_id"]) for row in calls}) == 120


def test_saturated_batches_reserve_slots_for_oldest_ready_records(bridge):
    worker, calls = bridge
    from datetime import datetime, timezone

    def record(source_id, message_id, published_at):
        return {
            "source_id": source_id, "source_message_id": str(message_id), "segment_id": "0",
            "source_published_at": datetime.fromtimestamp(published_at, timezone.utc).isoformat(),
            "kind": "cargo", "status": "active", "origin": "Алашанькоу",
            "destination": "Ташкент", "contacts": ["901234567"],
            "original_text": f"fixture-{source_id}-{message_id}",
        }

    worker.adapter.enqueue_many_with_outcomes([
        *(record("fresh", i, NOW - 3600) for i in range(60)),
        *(record("old", i, NOW - 9 * 24 * 3600 - i) for i in range(30)),
    ])

    result = worker.adapter.flush_bounded()

    assert result["batches_attempted"] == 2
    assert result["attempted_records"] == 90
    assert result["api_request_count"] == 2
    assert result["pending"] == 0
    assert sum(row["source_id"] == "old" for row in calls) >= 20
    assert len(calls) == len({(row["source_id"], row["source_message_id"], row["segment_id"])
                             for row in calls}) == 90


def test_cycle_duration_covers_bridge_stages_and_reports_flush_separately(bridge):
    worker, _ = bridge
    add(worker)

    result = worker.run_once()

    measured_stages = sum(result[key] for key in (
        "source_scan_ms", "parse_ms", "outbox_write_ms", "source_ack_ms", "flush_ms"))
    assert result["cycle_duration_ms"] >= measured_stages
    assert result["bridge_duration_ms"] >= result["cycle_duration_ms"] - result["lock_wait_ms"]
    assert result["flush_cycle_duration_ms"] >= 0



@pytest.mark.parametrize("times", [
    [100.0001, 100.0004, 100.0107],
    [100.0008, 100.0012, 100.0106],
])
def test_cycle_and_bridge_share_end_boundary_across_fractional_milliseconds(bridge, monkeypatch, times):
    worker, _ = bridge
    readings = iter(times)
    monkeypatch.setattr(queue_bridge.time, "monotonic", lambda: next(readings))
    monkeypatch.setattr(worker, "_run_locked", lambda: {"status": "ok"})

    result = worker.run_once()

    assert result["cycle_duration_ms"] == result["lock_wait_ms"] + result["bridge_duration_ms"]
    assert result["cycle_duration_ms"] == int(times[-1] * 1000) - int(times[0] * 1000)
    assert result["bridge_duration_ms"] >= 0


def test_disjoint_stage_durations_fit_enclosing_cycle_at_rounding_boundary():
    times = [100.0001, 100.0006, 100.0012, 100.0017, 100.0023, 100.0029]
    stages = [queue_bridge.elapsed_ms(start, end) for start, end in zip(times, times[1:])]
    assert sum(stages) == queue_bridge.elapsed_ms(times[0], times[-1])


def test_bounded_outbox_stops_after_failed_batch_and_preserves_backoff(bridge):
    worker, calls = bridge
    for i in range(120):
        worker.adapter.enqueue({
            "source_id": "backlog", "source_message_id": str(i), "segment_id": "0",
            "source_published_at": "2026-10-21T10:00:00+00:00", "kind": "cargo",
            "status": "active", "origin": "Алашанькоу", "destination": "Ташкент",
            "contacts": ["901234567"], "original_text": f"fixture-{i}",
        })
    worker.adapter.opener = lambda *args, **kwargs: (_ for _ in ()).throw(OSError("offline"))

    result = worker.run_once()
    assert result["status"] == "retry_scheduled"
    assert result["api_request_count"] == 1
    assert result["batches_attempted"] == 1
    assert result["pending"] == 120
    assert result["ready_pending"] == 70
    assert calls == []


def test_second_batch_failure_keeps_first_ack_and_retries_only_unacked_rows(bridge):
    worker, calls = bridge
    for i in range(120):
        worker.adapter.enqueue({
            "source_id": "backlog", "source_message_id": str(i), "segment_id": "0",
            "source_published_at": "2026-10-21T10:00:00+00:00", "kind": "cargo",
            "status": "active", "origin": "Алашанькоу", "destination": "Ташкент",
            "contacts": ["901234567"], "original_text": f"fixture-{i}",
        })
    successful_opener = worker.adapter.opener
    calls_made = 0

    def partial_opener(request, timeout):
        nonlocal calls_made
        calls_made += 1
        if calls_made == 1:
            return successful_opener(request, timeout)
        raise OSError("offline")

    worker.adapter.opener = partial_opener
    result = worker.run_once()
    assert result["status"] == "retry_scheduled"
    assert result["batches_attempted"] == 2
    assert result["api_request_count"] == 2
    assert result["sent"] == result["api_accepted"] == 50
    assert result["pending"] == 70
    assert result["ready_pending"] == 20
    with worker.adapter._connect() as state:
        delivered = state.execute("SELECT COUNT(*) FROM selected_outbox WHERE delivered_at IS NOT NULL").fetchone()[0]
        retrying = state.execute("SELECT COUNT(*) FROM selected_outbox WHERE attempts=1 AND delivered_at IS NULL").fetchone()[0]
    assert delivered == retrying == 50
    assert len(calls) == 50

    worker.adapter.opener = successful_opener
    worker.adapter.clock = lambda: NOW + 6
    resumed = worker.run_once()
    assert resumed["sent"] == 70
    assert resumed["pending"] == 0
    assert len(calls) == 120
    assert len({(row["source_id"], row["source_message_id"], row["segment_id"]) for row in calls}) == 120


def test_bridge_failure_logs_only_safe_stage_and_exception_class(monkeypatch, capsys):
    monkeypatch.setenv("EXTERNAL_FREIGHT_IMPORT_ENABLED", "true")
    monkeypatch.setenv("EXTERNAL_FREIGHT_SOURCE_DB", "/tmp/source.sqlite3")
    monkeypatch.setenv("EXTERNAL_FREIGHT_ADAPTER_DB", "/tmp/state.sqlite3")
    monkeypatch.setenv("EXTERNAL_FREIGHT_API_URL", "https://not-qa2.example/private")
    monkeypatch.setenv("EXTERNAL_FREIGHT_IMPORTER_KEY", "never-print-this")

    with pytest.raises(ValueError):
        queue_bridge.main()
    output = capsys.readouterr().out
    assert json.loads(output) == {
        "error_type": "ValueError",
        "failure_stage": "configuration",
        "status": "bridge_configuration_or_source_error",
    }
    assert "never-print-this" not in output
    assert "not-qa2.example" not in output


@pytest.mark.parametrize('phase,expected', [
    ('adapter', 'adapter_initialization'),
    ('worker', 'bridge_initialization'),
    ('cycle', 'bridge_cycle'),
])
def test_bridge_sqlite_failure_identifies_safe_stage(monkeypatch, capsys, phase, expected):
    monkeypatch.setenv('EXTERNAL_FREIGHT_IMPORT_ENABLED', 'true')
    monkeypatch.setenv('EXTERNAL_FREIGHT_SOURCE_DB', '/tmp/source.sqlite3')
    monkeypatch.setenv('EXTERNAL_FREIGHT_ADAPTER_DB', '/tmp/state.sqlite3')
    monkeypatch.setenv('EXTERNAL_FREIGHT_API_URL', 'https://qa2.urtruck.kz')
    monkeypatch.setenv('EXTERNAL_FREIGHT_SOURCE_MODE', 'incoming')
    monkeypatch.setattr(queue_bridge, 'validate_qa_target', lambda *args, **kwargs: None)
    def adapter():
        if phase == 'adapter': raise sqlite3.OperationalError('содержимое нельзя выводить')
        return object()
    class Worker:
        def __init__(self, *args):
            if phase == 'worker': raise sqlite3.OperationalError('содержимое нельзя выводить')
        def run_once(self):
            raise sqlite3.OperationalError('содержимое нельзя выводить')
    monkeypatch.setattr(queue_bridge, 'ExternalFreightFeedAdapter', adapter)
    monkeypatch.setattr(queue_bridge, 'IncomingQueueBridge', Worker)
    with pytest.raises(sqlite3.OperationalError):
        queue_bridge.main()
    output = capsys.readouterr().out
    assert json.loads(output)['failure_stage'] == expected
    assert 'содержимое' not in output


def test_bridge_retries_transient_sqlite_busy_and_reports_retry_count(monkeypatch, capsys):
    monkeypatch.setenv('EXTERNAL_FREIGHT_IMPORT_ENABLED', 'true')
    monkeypatch.setenv('EXTERNAL_FREIGHT_SOURCE_DB', '/tmp/source.sqlite3')
    monkeypatch.setenv('EXTERNAL_FREIGHT_ADAPTER_DB', '/tmp/state.sqlite3')
    monkeypatch.setenv('EXTERNAL_FREIGHT_API_URL', 'https://qa2.urtruck.kz')
    monkeypatch.setenv('EXTERNAL_FREIGHT_SOURCE_MODE', 'incoming')
    monkeypatch.setattr(queue_bridge, 'validate_qa_target', lambda *args, **kwargs: None)
    delays = []

    class Worker:
        def __init__(self):
            self.calls = 0

        def run_once(self):
            self.calls += 1
            if self.calls <= 2:
                error = sqlite3.OperationalError('database is locked; private details')
                error.sqlite_errorname = 'SQLITE_BUSY'
                raise error
            return {'status': 'delivered', 'sent': 1}

    worker = Worker()
    monkeypatch.setattr(queue_bridge, 'ExternalFreightFeedAdapter', lambda: object())
    monkeypatch.setattr(queue_bridge, 'IncomingQueueBridge', lambda *args: worker)
    monkeypatch.setattr(queue_bridge.time, 'sleep', delays.append)

    assert queue_bridge.main() == 0
    assert worker.calls == 3
    assert delays == [0.5, 1.0]
    assert json.loads(capsys.readouterr().out) == {
        'busy_retries': 2,
        'sent': 1,
        'status': 'delivered',
    }


def test_bridge_does_not_retry_unrelated_sqlite_error():
    class Worker:
        def run_once(self):
            error = sqlite3.OperationalError('database schema is corrupt')
            error.sqlite_errorname = 'SQLITE_CORRUPT'
            raise error

    delays = []
    with pytest.raises(sqlite3.OperationalError):
        queue_bridge.run_once_with_busy_retry(Worker(), sleep=delays.append)
    assert delays == []


def test_incoming_initialization_writes_metadata_only_on_change(bridge):
    published, _ = bridge
    queue_bridge.IncomingQueueBridge(published.source_path, published.adapter)
    with published.adapter._connect() as state:
        state.execute('CREATE TABLE meta_write_audit (kind TEXT NOT NULL)')
        state.execute('''CREATE TRIGGER meta_insert_audit AFTER INSERT ON incoming_bridge_meta
            BEGIN INSERT INTO meta_write_audit VALUES ('insert'); END''')
        state.execute('''CREATE TRIGGER meta_update_audit AFTER UPDATE ON incoming_bridge_meta
            BEGIN INSERT INTO meta_write_audit VALUES ('update'); END''')
    queue_bridge.IncomingQueueBridge(published.source_path, published.adapter)
    with published.adapter._connect() as state:
        assert state.execute('SELECT count(*) FROM meta_write_audit').fetchone()[0] == 0
    class NewRevision(queue_bridge.IncomingQueueBridge):
        parser_revision = 'test-new-revision'
    NewRevision(published.source_path, published.adapter)
    with published.adapter._connect() as state:
        assert state.execute('SELECT count(*) FROM meta_write_audit').fetchone()[0] == 1
        assert state.execute("SELECT value FROM incoming_bridge_meta WHERE key='parser_revision'").fetchone()[0] == 'test-new-revision'


def test_unchanged_metadata_initializes_during_concurrent_reader(bridge):
    published, _ = bridge
    queue_bridge.IncomingQueueBridge(published.source_path, published.adapter)
    reader = sqlite3.connect(published.adapter.db_path)
    reader.execute('BEGIN')
    reader.execute('SELECT value FROM incoming_bridge_meta').fetchall()
    try:
        from concurrent.futures import ThreadPoolExecutor
        with ThreadPoolExecutor(max_workers=1) as pool:
            future = pool.submit(queue_bridge.IncomingQueueBridge, published.source_path, published.adapter)
            try:
                future.result(timeout=2)
            finally:
                reader.rollback()
    finally:
        reader.close()


def test_missing_route_and_contact_do_not_block_clear_cargo(bridge):
    worker, calls = bridge
    add(worker, text="Нужен тент 22 тонны. Груз готов")
    assert worker.run_once()["sent"] == 1
    assert calls[0]["status"] == "active"
    assert calls[0]["classification_status"] == "approved"
    assert calls[0]["origin"] is None and calls[0]["destination"] is None


def test_published_bridge_splits_requests_and_reads_footer_contacts(bridge):
    worker, calls = bridge
    add(worker, text=(
        '1. Груз готов\nХоргос-Астана\n123456\n'
        '2. Груз готов\nАлматы-Москва\n+998990512603'))
    result = worker.run_once()
    assert result['scanned'] == 1
    assert result['enqueued'] == result['sent'] == 2
    assert result['segments'] == 2 and result['segments_created'] == 2
    assert result['segments_updated'] == result['segments_unchanged'] == 0
    assert [(item['segment_id'], item['origin'], item['destination'], item['contacts'], item['status'])
            for item in calls] == [
        ('block-1', 'Хоргос', 'Астана', ['123456'], 'active'),
        ('block-2', 'Алматы', 'Москва', ['+998990512603'], 'active'),
    ]


def test_one_footer_contact_is_shared_only_inside_same_published_post(bridge):
    worker, calls = bridge
    add(worker, text=(
        'Алматы — Самарканд\nГруз готов\nТент стандарт, 1 шт\nВес 7 тонн\n'
        'Ташкент — Алматы\nГруз готов\n15 тонн\nТел: +998 90 512 60 71'))
    result = worker.run_once()
    assert result['scanned'] == 1
    assert result['sent'] == 2
    assert [(item['segment_id'], item['kind'], item['contacts'], item['status']) for item in calls] == [
        ('block-1', 'cargo', ['+998 90 512 60 71'], 'active'),
        ('block-2', 'cargo', ['+998 90 512 60 71'], 'active'),
    ]


def test_multiple_footer_contacts_are_not_shared_between_segments(bridge):
    worker, calls = bridge
    add(worker, text=(
        '1. Груз готов\nХоргос-Астана\n+998901234567\n'
        '2. Груз готов\nАлматы-Москва\n+998901234568'))
    result = worker.run_once()
    assert result['sent'] == 2
    assert [item['contacts'] for item in calls] == [['+998901234567'], ['+998901234568']]


def test_post_footer_phone_must_be_on_final_nonempty_line(bridge):
    worker, calls = bridge
    add(worker, text=(
        '1. Груз готов\nХоргос-Астана\n+998905126071\nУсловия: тент\n'
        '2. Груз готов\nАлматы-Москва\nОплата по договорённости\nДата 28.10.2026'))
    result = worker.run_once()
    assert result['sent'] == 2
    assert calls[0]['contacts'] == ['+998905126071']
    assert calls[1]['contacts'] == [] and calls[1]['status'] == 'review'
    assert worker.run_once()['scanned'] == 0


def test_published_vehicle_needs_one_location_and_contact(bridge):
    worker, calls = bridge
    add(worker, text='Есть свободная машина\nХоргос\n123456')
    assert worker.run_once()['sent'] == 1
    assert (calls[0]['kind'], calls[0]['status'], calls[0]['origin'], calls[0]['contacts']) == (
        'vehicle', 'active', 'Хоргос', ['123456'])


def test_published_route_without_contact_is_not_blocked(bridge):
    worker, calls = bridge
    add(worker, text='Груз готов\nХоргос → Алматы')
    assert worker.run_once()['sent'] == 1
    assert calls[0]['status'] == 'active'
    assert calls[0]['contacts'] == []


def test_published_bridge_does_not_treat_username_or_numeric_field_as_phone(bridge):
    worker, calls = bridge
    add(worker, text='Груз готов\nХоргос → Алматы\nЦена 12345678 USD')
    with sqlite3.connect(worker.source_path) as db:
        db.execute('UPDATE queue SET phones=? WHERE id=1', ('["@driver123", "12345678", "22 тонн"]',))
    assert worker.run_once()['sent'] == 1
    assert calls[0]['contacts'] == []
    assert calls[0]['status'] == 'active'


def test_published_bridge_accepts_a_local_number_from_source_contacts(bridge):
    worker, calls = bridge
    add(worker, text='Груз готов\nХоргос → Алматы')
    with sqlite3.connect(worker.source_path) as db:
        db.execute('UPDATE queue SET phones=? WHERE id=1', ('["901234567"]',))
    assert worker.run_once()['sent'] == 1
    assert calls[0]['contacts'] == ['901234567']
    assert calls[0]['status'] == 'active'


def test_parser_revision_replays_published_records_already_seen_by_old_parser(bridge):
    worker, calls = bridge
    add(worker)
    with sqlite3.connect(worker.source_path) as source:
        row = source.execute('SELECT * FROM queue WHERE id=1').fetchone()
    legacy_revision = hashlib.sha256(json.dumps(row, ensure_ascii=False, default=str).encode()).hexdigest()
    with worker.adapter._connect() as state:
        state.execute('INSERT INTO published_bridge_seen_v2 VALUES(?,?)', (1, legacy_revision))
    result = worker.run_once()
    assert result['scanned'] == result['sent'] == 1
    assert calls[0]['contacts'] == []
    assert calls[0]['status'] == 'active'
    assert worker.run_once()['scanned'] == 0


def test_editing_multisegment_publication_closes_removed_segment(bridge):
    worker, calls = bridge
    add(worker, text=(
        '1. Груз готов\nХоргос-Астана\n+77000000001\n'
        '2. Груз готов\nАлматы-Москва\n+77000000002'))
    assert worker.run_once()['sent'] == 2
    with sqlite3.connect(worker.source_path) as source:
        source.execute('UPDATE queue SET text=? WHERE id=1',
                       ('Груз готов\nХоргос-Астана\n+77000000001',))
    assert worker.run_once()['sent'] == 3
    assert any(item['segment_id'] == 'block-2' and item['status'] == 'closed' for item in calls)


def test_disabled_or_missing_key_does_not_deliver(bridge, monkeypatch):
    worker, calls = bridge
    add(worker)
    monkeypatch.delenv("EXTERNAL_FREIGHT_IMPORT_ENABLED")
    assert worker.run_once()["status"] == "disabled"
    monkeypatch.setenv("EXTERNAL_FREIGHT_IMPORT_ENABLED", "true")
    worker.adapter.importer_key = ""
    assert worker.run_once()["status"] == "not_configured"
    assert calls == []


@pytest.mark.parametrize("url", [
    "https://urtruck.kz", "http://qa2.urtruck.kz", "https://qa2.urtruck.kz.evil.test",
    "https://user:pass@qa2.urtruck.kz", "https://qa2.urtruck.kz/path",
    "https://qa2.urtruck.kz?redirect=production",
])
def test_production_and_other_destinations_rejected(url):
    with pytest.raises(ValueError):
        validate_qa_target(url)


def test_bad_source_record_does_not_block_following_record(bridge):
    worker, calls = bridge
    add(worker, 1, text="x" * 31000)
    add(worker, 2)
    result = worker.run_once()
    assert result["rejected"] == 1
    assert result["sent"] == 1
    assert worker.run_once()["scanned"] == 0


def test_contact_footer_fix_advances_each_bridge_parser_revision():
    from services.external_freight_queue_bridge import (
        IncomingQueueBridge,
        OwnedTelegramQueueBridge,
        PARSER_REVISION,
    )

    assert PARSER_REVISION == IncomingQueueBridge.parser_revision == "20261101-core-fields-v17"
    assert OwnedTelegramQueueBridge.parser_revision == "20261101-core-fields-v17"
    assert PublishedQueueBridge.parser_revision == "20261101-core-fields-v12"


def test_delivered_source_edit_and_closure_are_replayed_after_restart(bridge):
    worker, calls = bridge
    add(worker)
    assert worker.run_once()["sent"] == 1
    published_at = calls[-1]["source_published_at"]
    with sqlite3.connect(worker.source_path) as db:
        db.execute("UPDATE queue SET text=text || '\nЦена 5800 USD', phones=? WHERE id=1", ('["+77770000001"]',))
    worker = PublishedQueueBridge(worker.source_path, worker.adapter)
    assert worker.run_once()["sent"] == 1
    assert calls[-1]["amount"] == 5800
    assert calls[-1]["contacts"] == ["+77770000001"]
    assert calls[-1]["source_published_at"] == published_at
    assert worker.run_once()["scanned"] == 0
    with sqlite3.connect(worker.source_path) as db:
        db.execute("UPDATE queue SET text='Уже нашли машину' WHERE id=1")
    worker = PublishedQueueBridge(worker.source_path, worker.adapter)
    assert worker.run_once()["sent"] == 1
    assert calls[-1]["status"] == "closed"
    assert calls[-1]["source_published_at"] == published_at
    assert worker.run_once()["scanned"] == 0


def test_contact_only_edit_is_replayed_and_legacy_seen_schema_migrates(bridge):
    worker, calls = bridge
    add(worker)
    # Старая схема без ревизий сохраняется; уже seen надо пересверить один раз.
    with worker.adapter._connect() as db:
        db.execute("DROP TABLE published_bridge_seen")
        db.execute("CREATE TABLE published_bridge_seen(destination_message INTEGER PRIMARY KEY)")
        db.execute("INSERT INTO published_bridge_seen VALUES(1)")
    worker = PublishedQueueBridge(worker.source_path, worker.adapter)
    assert worker.run_once()["sent"] == 1
    with sqlite3.connect(worker.source_path) as db:
        db.execute("UPDATE queue SET phones=? WHERE id=1", ('["+77770000002"]',))
    assert worker.run_once()["sent"] == 1
    assert calls[-1]["contacts"] == ["+77770000002"]
    assert worker.run_once()["scanned"] == 0


@pytest.mark.parametrize("invalid_first", [False, True])
def test_colliding_destination_numbers_do_not_starve_later_batches(bridge, invalid_first):
    worker, calls = bridge
    # Разные исходные каналы могут иметь одинаковые номера публикаций.
    for ident in range(1, 62):
        add(worker, ident, destination=1,
            text="x" * 31000 if invalid_first and ident == 1 else None)
    with sqlite3.connect(worker.source_path) as db:
        db.execute("UPDATE queue SET source_id='source-' || id, source_message=1")
    before = hashlib.sha256(worker.source_path.read_bytes()).hexdigest()
    assert worker.run_once()["scanned"] == 50
    worker = PublishedQueueBridge(worker.source_path, worker.adapter)
    assert worker.run_once()["scanned"] == 11
    worker = PublishedQueueBridge(worker.source_path, worker.adapter)
    assert worker.run_once()["scanned"] == 0
    assert len(calls) == 61 - int(invalid_first)
    assert len({r["source_id"] for r in calls}) == len(calls)
    assert hashlib.sha256(worker.source_path.read_bytes()).hexdigest() == before


def test_edit_of_one_colliding_row_does_not_replay_its_neighbour(bridge):
    worker, calls = bridge
    add(worker, 1, destination=7)
    add(worker, 2, destination=7)
    assert worker.run_once()["sent"] == 2
    assert worker.run_once()["scanned"] == 0
    with sqlite3.connect(worker.source_path) as db:
        db.execute("UPDATE queue SET text=text || '\nЦена 5800 USD' WHERE id=1")
    worker = PublishedQueueBridge(worker.source_path, worker.adapter)
    assert worker.run_once()["scanned"] == 1
    assert calls[-1]["source_message_id"] == "1"
    assert calls[-1]["amount"] == 5800
    assert worker.run_once()["scanned"] == 0



def test_v2_upgrade_preserves_legacy_state_and_pending_delivery(bridge):
    worker, calls = bridge
    add(worker, 1, destination=7)
    add(worker, 2, destination=7)
    opener = worker.adapter.opener
    worker.adapter.opener = lambda *a, **kw: (_ for _ in ()).throw(OSError("offline"))
    assert worker.run_once()["status"] == "retry_scheduled"
    assert worker.adapter.pending_count() == 2
    with worker.adapter._connect() as db:
        # Состояние предыдущего моста: одна неоднозначная отметка и durable retry.
        db.execute("DROP TABLE published_bridge_seen_v2")
        db.execute("DROP TABLE published_bridge_rejections_v2")
        db.execute("INSERT OR REPLACE INTO published_bridge_seen VALUES(?,?)", (7, "legacy-revision"))
        db.execute("INSERT OR REPLACE INTO published_bridge_rejections VALUES(?,?)", (7, "legacy-rejection"))
        before = [tuple(r) for r in db.execute("SELECT * FROM selected_outbox ORDER BY source_message_id")]
    worker = PublishedQueueBridge(worker.source_path, worker.adapter)
    with worker.adapter._connect() as db:
        assert [tuple(r) for r in db.execute("SELECT * FROM selected_outbox ORDER BY source_message_id")] == before
        assert tuple(db.execute("SELECT * FROM published_bridge_seen").fetchone()) == (7, "legacy-revision")
        assert tuple(db.execute("SELECT * FROM published_bridge_rejections").fetchone()) == (7, "legacy-rejection")
    worker.adapter.opener = opener
    worker.adapter.clock = lambda: NOW + 61
    result = worker.run_once()
    assert result["scanned"] == result["sent"] == 2
    assert len(calls) == 2
    assert worker.adapter.pending_count() == 0
    assert worker.run_once()["scanned"] == 0
