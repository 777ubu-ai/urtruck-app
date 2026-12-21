"""Daily, privacy-limited activity aggregates. Best effort, independent of marketplace writes."""
import os
import sqlite3
import threading
from time import time
from datetime import datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

ZONE = ZoneInfo("Asia/Almaty")
SCREENS = {
    "Feed": "feed", "CargoDetail": "feed", "TripDetail": "feed",
    "Queue": "border", "CargoRuqsatInfo": "border", "Border": "border",
    "Deals": "chat", "Chat": "chat", "ChatsList": "chat",
    "MyWork": "work", "MyTripsList": "work", "CreateTrip": "work", "CreateCargo": "work",
}
_lock = threading.Lock()
_initialized = set()
_cleaned = {}

def _path():
    return os.environ.get("URTRUCK_ACTIVITY_DB", "")

def _today():
    return datetime.now(ZONE).date()

def _connect(path):
    with _lock:
        if path not in _initialized:
            fd = os.open(path, os.O_WRONLY | os.O_CREAT, 0o600)
            os.close(fd)
            with sqlite3.connect(path, timeout=0.1) as c:
                c.execute("PRAGMA journal_mode=WAL")
                c.execute("CREATE TABLE IF NOT EXISTS user_days(day TEXT NOT NULL, user_id TEXT NOT NULL, role TEXT NOT NULL, PRIMARY KEY(day,user_id,role))")
                c.execute("CREATE TABLE IF NOT EXISTS activity_sessions(day TEXT NOT NULL, user_id TEXT NOT NULL, last_seen REAL NOT NULL, sessions INTEGER NOT NULL, PRIMARY KEY(day,user_id))")
                c.execute("CREATE TABLE IF NOT EXISTS screen_days(day TEXT NOT NULL, user_id TEXT NOT NULL, screen TEXT NOT NULL, PRIMARY KEY(day,user_id,screen))")
            _initialized.add(path)
    return sqlite3.connect(path, timeout=0.1)

def record(user, screen=""):
    path = _path()
    uid = str(user.get("id") or "")
    role = user.get("role")
    if not path or not uid or role not in ("driver", "client"):
        return
    try:
        today = _today()
        day = today.isoformat()
        category = SCREENS.get(screen)
        with _connect(path) as c:
            c.execute("INSERT OR IGNORE INTO user_days VALUES (?,?,?)", (day, uid, role))
            c.execute("""INSERT INTO activity_sessions VALUES (?,?,?,1)
                ON CONFLICT(day,user_id) DO UPDATE SET
                sessions=activity_sessions.sessions + CASE WHEN excluded.last_seen-activity_sessions.last_seen >= 1800 THEN 1 ELSE 0 END,
                last_seen=max(activity_sessions.last_seen,excluded.last_seen)""", (day, uid, time()))
            if category:
                c.execute("INSERT OR IGNORE INTO screen_days VALUES (?,?,?)", (day, uid, category))
            if _cleaned.get(path) != day:
                cutoff = (today - timedelta(days=34)).isoformat()
                c.execute("DELETE FROM user_days WHERE day < ?", (cutoff,))
                c.execute("DELETE FROM screen_days WHERE day < ?", (cutoff,))
                c.execute("DELETE FROM activity_sessions WHERE day < ?", (cutoff,))
                _cleaned[path] = day
    except (OSError, sqlite3.Error, ValueError):
        return

def snapshot():
    path = _path()
    if not path or not Path(path).is_file():
        return {"available": False}
    try:
        today = _today()
        uri = Path(path).resolve().as_uri() + "?mode=ro"
        with sqlite3.connect(uri, uri=True, timeout=0.2) as c:
            first = c.execute("SELECT min(day) FROM user_days").fetchone()[0]
            periods = {}
            for days in (1, 7, 30):
                start = (today - timedelta(days=days-1)).isoformat()
                total = c.execute("SELECT count(DISTINCT user_id) FROM user_days WHERE day>=? AND day<=?", (start,today.isoformat())).fetchone()[0]
                roles = dict(c.execute("SELECT role,count(DISTINCT user_id) FROM user_days WHERE day>=? AND day<=? GROUP BY role", (start,today.isoformat())))
                periods[str(days)] = {"total":total,"driver":roles.get("driver",0),"client":roles.get("client",0)}
            frequency = c.execute("SELECT coalesce(sum(sessions=1),0),coalesce(sum(sessions>=2),0) FROM activity_sessions WHERE day=?", (today.isoformat(),)).fetchone()
            screens = dict(c.execute("SELECT screen,count(DISTINCT user_id) FROM screen_days WHERE day=? GROUP BY screen", (today.isoformat(),)))
        return {"available":True,"first_day":first,"day":today.isoformat(),"periods":periods,"screens_today":screens,"frequency_today":{"once":frequency[0],"twice_or_more":frequency[1]}}
    except (OSError, sqlite3.Error, ValueError):
        return {"available":False}
