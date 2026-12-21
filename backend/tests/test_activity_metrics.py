from services import activity_metrics as m

def test_activity_deduplicates_and_excludes_guests(tmp_path, monkeypatch):
    monkeypatch.setenv("URTRUCK_ACTIVITY_DB", str(tmp_path / "activity.db"))
    assert not m.snapshot()["available"]
    m.record({"id":"a","role":"driver"}, "Queue")
    m.record({"id":"a","role":"driver"}, "Queue")
    m.record({"id":"b","role":"client"}, "Feed")
    m.record({"id":"g","role":"guest"}, "Feed")
    data = m.snapshot()
    assert data["periods"]["1"] == {"total":2,"driver":1,"client":1}
    assert data["screens_today"] == {"border":1,"feed":1}

def test_unknown_screen_is_not_stored(tmp_path, monkeypatch):
    monkeypatch.setenv("URTRUCK_ACTIVITY_DB", str(tmp_path / "activity.db"))
    m.record({"id":"a","role":"driver"}, "private payload")
    assert m.snapshot()["screens_today"] == {}

def test_missing_path_is_unavailable(monkeypatch):
    monkeypatch.delenv("URTRUCK_ACTIVITY_DB", raising=False)
    m.record({"id":"a","role":"driver"})
    assert not m.snapshot()["available"]

def test_activity_sessions_after_idle(tmp_path, monkeypatch):
    monkeypatch.setenv("URTRUCK_ACTIVITY_DB", str(tmp_path / "activity.db"))
    monkeypatch.setattr(m, "time", lambda: 1000)
    m.record({"id":"a","role":"driver"})
    monkeypatch.setattr(m, "time", lambda: 1100)
    m.record({"id":"a","role":"driver"})
    monkeypatch.setattr(m, "time", lambda: 2900)
    m.record({"id":"a","role":"driver"})
    assert m.snapshot()["frequency_today"] == {"once":0,"twice_or_more":1}
