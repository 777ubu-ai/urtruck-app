"""Сверка снимков и применение плана только на синтетической SQLite."""

import importlib.util
import json
import sys
from copy import deepcopy
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

from database import external_freight_dal as dal
from database.external_freight_connection import get_conn

SCRIPT = Path(__file__).resolve().parents[2] / "scripts/qa/plan_test_feed_parity.py"
spec = importlib.util.spec_from_file_location("plan_test_feed_parity", SCRIPT)
parity = importlib.util.module_from_spec(spec)
spec.loader.exec_module(parity)

SOURCE = "synthetic-public"
CHANNEL = "synthetic_channel"
ALLOWED = {(SOURCE, CHANNEL)}
CARGO = "Алматы → Астана\nНужен тент, груз готов"
VEHICLE = "Свободная машина в Алматы, ищу груз"


def offer(message="1", kind="cargo", **changes):
    stamp = datetime.now(timezone.utc) - timedelta(hours=44)
    return {
        "source_id": SOURCE, "origin_source": CHANNEL, "source_message_id": message, "segment_id": "0",
        "source_published_at": stamp.isoformat(), "expires_at": (stamp + timedelta(days=10)).isoformat(),
        "original_text": CARGO if kind == "cargo" else VEHICLE,
        "kind": kind, "status": "active", **changes,
    }


def snapshot(*rows, target=(), expired=()):
    return {"public": list(rows), "test": list(target), "expired_fingerprints": list(expired)}


def test_dry_run_and_replay_preserve_existing_items_and_bookmarks(tmp_path, monkeypatch):
    monkeypatch.setenv("EXTERNAL_FREIGHT_DB_PATH", str(tmp_path / "synthetic.sqlite3"))
    dal.init_schema()
    old = offer("old", original_text=CARGO + " 22 т", classification_status="approved")
    item_id = dal.import_records([old])[0]["id"]
    assert dal.set_bookmark("driver", item_id, "cargo", True)["saved"]

    def state():
        with get_conn() as db:
            return ([dict(row) for row in db.execute("SELECT * FROM external_freight_items")],
                    [dict(row) for row in db.execute("SELECT * FROM external_freight_bookmarks")])

    before, bookmarks = state()
    cargo = offer("2", id=item_id, saved=True, contacts=["private"])
    vehicle = offer("3", "vehicle")
    data = snapshot({**old, "original_text": "Изменённый текст"}, cargo, vehicle, target=before)
    original = deepcopy(data)
    records, report = parity.plan(data, ALLOWED)
    assert data == original
    assert state() == (before, bookmarks)
    assert report["would_create"] == {"cargo": 1, "vehicle": 1}
    assert report["skipped"] == {"existing_identity": 1}
    assert all(row["origin_source"] == CHANNEL for row in records)
    assert all(not {"id", "owner_id", "saved"} & set(row) and not row["contacts"] for row in records)
    assert [row["source_published_at"] for row in records] == [
        cargo["source_published_at"], vehicle["source_published_at"]]

    # Только здесь применяем план к временной синтетике штатной функцией.
    results = dal.import_records(records)
    assert [(r["result"], r["status"]) for r in results] == [("created", "active")] * 2
    after, saved = state()
    assert saved == bookmarks and before[0] in after
    assert len({r["id"] for r in after}) == 3
    assert dal.count_active_items("cargo") == 2
    assert dal.count_active_items("vehicle") == 1
    saved_items = dal.list_items(kind="cargo", owner_id="driver", saved_only=True)["items"]
    assert [(row["id"], row["saved"]) for row in saved_items] == [(item_id, True)]
    assert dal.list_items(kind="cargo", owner_id="other", saved_only=True)["items"] == []
    for source, result in zip((cargo, vehicle), results):
        assert dal.get_item(result["id"])["source_published_at"] == source["source_published_at"]
    assert parity.plan({**data, "test": after}, ALLOWED)[0] == []


def test_no_first_winner_for_ambiguous_identity_or_text_and_instant():
    row = offer()
    alias = {**row, "source_message_id": "2", "original_text": CARGO.upper().replace("\n", "  "),
             "source_published_at": parity.timestamp(row["source_published_at"]).astimezone(
                 timezone(timedelta(hours=5))).isoformat()}
    for other in (alias, {**row, "original_text": CARGO + "!"}, row):
        for batch in ([row, other], [other, row]):
            records, report = parity.plan(snapshot(*batch), ALLOWED)
            assert not records and report["skipped"] == {"ambiguous": 2}
    assert parity.plan(snapshot(row, target=[alias]), ALLOWED)[1]["skipped"] == {"public_overlap": 1}
    assert parity.plan(snapshot(row, target=[alias, row]), ALLOWED)[1]["skipped"] == {"ambiguous": 1}
    undated = {**alias, "source_published_at": None}
    assert parity.plan(snapshot(row, target=[undated]), ALLOWED)[1]["skipped"] == {"ambiguous": 1}
    split = {**row, "segment_id": "block-1"}
    assert parity.plan(snapshot(row, target=[split]), ALLOWED)[1]["skipped"] == {"ambiguous_segment": 1}


@pytest.mark.parametrize("change,reason", [
    ({"source_id": "other"}, "unapproved_source"),
    ({"origin_source": "other_channel"}, "unapproved_source"),
    ({"source_message_id": ""}, "invalid_identity_text_or_date"),
    ({"source_published_at": None}, "invalid_identity_text_or_date"),
    ({"source_published_at": "2026-12-21T10:00:00"}, "invalid_identity_text_or_date"),
    ({"source_published_at": "2000-01-01T00:00:00Z"}, "outside_window"),
    ({"source_published_at": "2099-01-01T00:00:00Z"}, "outside_window"),
    ({"expires_at": "2000-01-01T00:00:00Z"}, "source_expired"),
    ({"expires_at": None}, "invalid_record"),
    ({"status": "review"}, "not_public_active"),
    ({"status": "closed"}, "not_public_active"),
    ({"status": "hidden"}, "not_public_active"),
    ({"kind": "carrier"}, "not_public_active"),
    ({"created_by": "user"}, "not_public_active"),
    ({"owner_id": "user"}, "not_public_active"),
    ({"original_text": "[ar-141-acceptance] " + CARGO}, "not_public_active"),
    ({"segment_id": "block-2"}, "ambiguous_segment"),
    ({"original_text": "1. Алматы → Москва\nГруз: шины\n2. Астана → Бишкек\nЕсть свободная машина"}, "ambiguous_segment"),
    ({"original_text": VEHICLE}, "classification_conflict"),
])
def test_unsafe_candidates_are_skipped(change, reason):
    records, report = parity.plan(snapshot(offer(**change)), ALLOWED)
    assert not records and report["skipped"] == {reason: 1}


def test_existing_hidden_and_expired_keys_cannot_be_reactivated():
    row = offer()
    assert not parity.plan(snapshot(row, target=[{**row, "status": "hidden"}]), ALLOWED)[0]
    fingerprint = dal._source_fingerprint(*parity.identity(row))
    records, report = parity.plan(snapshot(row, expired=[fingerprint]), ALLOWED)
    assert not records and report["skipped"] == {"previously_expired": 1}
    with pytest.raises(ValueError):
        parity.plan({"public": [row], "test": []}, ALLOWED)
    with pytest.raises(ValueError):
        parity.plan(snapshot(row, target=[{}]), ALLOWED)


def test_cli_emits_only_statistics(monkeypatch, capsys):
    from io import StringIO
    monkeypatch.setattr(sys, "argv", ["plan", "--allow-source", SOURCE, CHANNEL])
    monkeypatch.setattr(sys, "stdin", StringIO(json.dumps(snapshot(offer()))))
    parity.main()
    assert json.loads(capsys.readouterr().out) == {
        "mode": "dry_run", "scanned": 1, "would_create": {"cargo": 1, "vehicle": 0}, "skipped": {}}
