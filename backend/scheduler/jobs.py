"""Фоновые задачи: парсинг и переоценка."""
import sys
import time
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from apscheduler.schedulers.background import BackgroundScheduler
from apscheduler.triggers.interval import IntervalTrigger
from apscheduler.triggers.cron import CronTrigger

from database import db
from parsers import telegram_parser
from scoring.engine import calculate_score
from scheduler.backup_job import run_backup
from datetime import datetime, timezone


def parse_telegram_job():
    print(f"[{datetime.now().isoformat()}] TG parse start")
    try:
        n = telegram_parser.run()
        print(f"  processed {n} messages")
    except Exception as e:
        print(f"  ERROR: {e}")


def border_booking_reminders_job():
    """Queue due, account-scoped Border reminders and reconcile provider states."""
    try:
        from services.border_booking_reminders import queue_due_reminders
        stats = queue_due_reminders(limit=100)
        if stats.get("queued") or stats.get("sent") or stats.get("failed"):
            print(f"[border-reminders] queued={stats.get('queued',0)} sent={stats.get('sent',0)} failed={stats.get('failed',0)}", flush=True)
    except Exception as e:
        print(f"[border-reminders] worker failed (continuing): {type(e).__name__}", flush=True)


def cgr_booking_monitor_job():
    """Reconcile durable booking watches; CGR errors never imply cancellation."""
    import asyncio
    try:
        from cgr.queue_watch import check_watches
        stats = asyncio.run(check_watches())
        if stats.get("errors") or stats.get("unresolved"):
            print(f"[cgr-booking-monitor] watches={stats.get('watches', 0)} errors={stats.get('errors', 0)} unresolved={stats.get('unresolved', 0)}", flush=True)
    except Exception as e:
        # The scheduler remains alive and retries on the next interval.
        print(f"[cgr-booking-monitor] worker failed (continuing): {type(e).__name__}", flush=True)


def push_outbox_drain_job():
    """Drains backend/services/push_gateway.py's push_outbox table.

    Root cause this fixes (push-recovery track, confirmed by forensic audit):
    push_gateway.enqueue_event() was already called on every event_key'd send
    (services/push_sender.py `send()`), but nothing ever called
    process_pending_once() in production — rows piled up 'pending' forever
    with zero retries whenever the inline synchronous send failed. Wiring
    this job (not a bespoke loop/thread) reuses the exact same singleton-lock
    + max_instances=1 + coalesce=True + per-job-try/except guarantees
    start_scheduler() already provides for every other job below, so this
    gets "only one process runs it, never overlaps itself, a crash in this
    job never takes down the process" for free instead of re-implementing
    them.
    """
    try:
        from services.push_sender import drain_outbox_once
        stats = drain_outbox_once(limit=50)
        if stats.get("picked"):
            print(
                f"[push-outbox] picked={stats['picked']} sent={stats['sent']} "
                f"retry={stats.get('retry', 0)} failed={stats['failed']} "
                f"expired={stats.get('expired', 0)} dead={stats['dead']}",
                flush=True,
            )
    except Exception as e:
        # A single bad batch must not take the scheduler process down —
        # matches the per-job try/except convention every job here follows.
        print(f"[push-outbox] drain job failed (continuing): {e}", flush=True)


def voice_processing_drain_job():
    """Run one hidden voice STT job at a time.

    Speech inference is intentionally bounded independently of the push
    worker: a slow model must never delay chat delivery or push outbox drain.
    The job table itself still atomically claims rows for safety across
    processes.
    """
    try:
        from services.voice_processing import process_pending_once
        stats = process_pending_once(limit=1)
        if stats.get("picked"):
            print(
                "[voice-stt] "
                f"picked={stats['picked']} ready={stats['ready']} "
                f"retry={stats['failed_retryable']} failed={stats['failed_permanent']}",
                flush=True,
            )
    except Exception as e:
        print(f"[voice-stt] worker failed (continuing): {type(e).__name__}", flush=True)


def gps_heartbeat_check_job():
    """Push-recovery track, Phase 4: fires trip.gps_lost/gps_restored, which
    previously existed only as declared event-type constants with no
    producer (see api/marketplace.py:check_gps_heartbeats_job for the actual
    stale-detection query and dedup guard, built on the real
    deal_tracking.last_signal_at heartbeat already maintained by every
    driver location ping — not invented telemetry)."""
    try:
        from api.marketplace import check_gps_heartbeats_job as _check
        stats = _check()
        if stats.get("fired"):
            print(f"[gps-heartbeat] checked={stats['checked']} fired={stats['fired']}", flush=True)
    except Exception as e:
        print(f"[gps-heartbeat] check failed (continuing): {e}", flush=True)


def external_freight_retention_job():
    """Сохраняет совместимый вызов: истечение не удаляет записи и связи."""
    try:
        from database.external_freight_dal import purge_expired_items
        removed = purge_expired_items()
        if removed:
            print(f"[external-feed-retention] purged={removed} batch_limit=500", flush=True)
    except Exception as e:
        print(f"[external-feed-retention] cleanup failed (continuing): {type(e).__name__}", flush=True)


def monthly_rescore_job():
    """Переоценка всех водителей — раз в месяц."""
    print(f"[{datetime.now().isoformat()}] Monthly rescore start")
    from database.db import get_conn
    with get_conn() as c:
        rows = c.execute("SELECT user_id FROM driver_scores").fetchall()
    for row in rows:
        try:
            calculate_score(row["user_id"], None)
        except Exception as e:
            print(f"  Error rescoring {row['user_id']}: {e}")
    print(f"  Rescored {len(rows)} drivers")


def push_reminders_job():
    """Напоминания с серверными preferences и устойчивыми событиями."""
    from services.scheduled_notifications import reminders_job
    return reminders_job(now=datetime.utcnow())


def expired_notify_job():
    """Lifecycle по 30-дневной публикации, без привязки к дате маршрута."""
    from services.scheduled_notifications import lifecycle_job
    return lifecycle_job(now=datetime.utcnow())


def owned_publication_expiry_job():
    """Истечение без открытия приложения; до отдельной миграции — no-op."""
    import sqlite3
    from pathlib import Path
    import config
    from services import owned_publication_periods
    path = Path(config.DB_PATH).resolve()
    if not path.is_file():
        return
    with sqlite3.connect(path.as_uri() + '?mode=ro', uri=True) as conn:
        if not owned_publication_periods.is_enabled(conn):
            return
    from services.bid_expiry import expire_stale_marketplace
    return expire_stale_marketplace()


def no_bids_notify_job():
    """Один согласованный inbox/outbox повод на ID публикации."""
    from services.scheduled_notifications import no_bids_job
    return no_bids_job(now=datetime.utcnow())


# P0-8 (08.08.2026): раньше start_scheduler() вызывался ТОЛЬКО из
# `if __name__ == "__main__"` (ручной запуск модуля), а FastAPI-startup его
# не звал → в production не работали ЧАСОВЫЕ БЭКАПЫ БД, продуктовые пуши
# (reminders/expired/no-bids) и месячная переоценка скоринга. Теперь
# scheduler стартует из main.py startup, но безопасно:
#   * модульный синглтон (_scheduler) — повторный вызов не плодит джобы;
#   * файловый lock (fcntl) — если процессов/воркеров вдруг станет >1,
#     scheduler поднимет ТОЛЬКО тот, кто захватил lock (остальные — no-op),
#     иначе бэкап/пуши дублировались бы N раз;
#   * max_instances=1 + coalesce=True — наложение долгих джоб не копится;
#   * per-job try/except уже внутри каждой job-функции (краш одной не роняет
#     ни процесс, ни остальные).
# Отключается через URTRUCK_ENABLE_SCHEDULER=0 (например для отдельного
# worker-процесса, если инфраструктура переедет на несколько воркеров и
# scheduler вынесут в один из них явно).
_scheduler = None
_lock_fh = None


def _acquire_singleton_lock():
    """Best-effort межпроцессный lock. True — мы владелец (стартуем
    scheduler), False — другой процесс уже держит lock (пропускаем).
    На платформах без fcntl (например Windows) деградирует к «владелец»
    (модульный синглтон всё равно защищает в пределах процесса)."""
    global _lock_fh
    import os
    import tempfile
    lock_path = os.getenv("URTRUCK_SCHEDULER_LOCK") or os.path.join(
        tempfile.gettempdir(), "urtruck-scheduler.lock")
    try:
        import fcntl
    except ImportError:
        return True
    try:
        _lock_fh = open(lock_path, "w")
        fcntl.flock(_lock_fh.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        _lock_fh.write(str(os.getpid()))
        _lock_fh.flush()
        return True
    except (OSError, IOError):
        if _lock_fh:
            try:
                _lock_fh.close()
            except Exception:
                pass
            _lock_fh = None
        return False


def start_scheduler():
    """Идемпотентный безопасный старт. Возвращает scheduler, либо None если
    выключен/не захвачен lock/уже запущен."""
    global _scheduler
    import os
    if os.getenv("URTRUCK_ENABLE_SCHEDULER", "1").lower() in ("0", "false", "no"):
        print("[scheduler] disabled via URTRUCK_ENABLE_SCHEDULER=0")
        return None
    if _scheduler is not None:
        print("[scheduler] already running, skip")
        return _scheduler
    if not _acquire_singleton_lock():
        print("[scheduler] another process holds the singleton lock, skip")
        return None
    sched = BackgroundScheduler(timezone="UTC", job_defaults={
        "max_instances": 1,   # не запускать джобу, если предыдущий прогон ещё идёт
        "coalesce": True,      # пропущенные тики схлопнуть в один
        "misfire_grace_time": 3600,
    })
    # Парсинг каждые 6 часов
    sched.add_job(parse_telegram_job, IntervalTrigger(hours=6), id="telegram_parse")
    # Переоценка 1-го числа каждого месяца в 03:00
    sched.add_job(monthly_rescore_job, CronTrigger(day=1, hour=3, minute=0), id="monthly_rescore")
    # Бэкап БД каждый час
    sched.add_job(run_backup, IntervalTrigger(hours=1), id="db_backup")
    # Бот-напоминания: 10:00 UTC+6 (04:00 UTC) = Алматы утро
    sched.add_job(push_reminders_job, CronTrigger(hour=4, minute=0), id="push_reminders")
    # Уведомление о просроченных публикациях: 05:00 UTC (11:00 Алматы)
    sched.add_job(expired_notify_job, CronTrigger(hour=5, minute=0), id="expired_notify")
    sched.add_job(owned_publication_expiry_job, IntervalTrigger(minutes=1), id="owned_publication_expiry")
    # «Пока нет предложений» (18ч без ставок) — проверяем каждые 3 часа,
    # дедуп по data_json удерживает один пуш на публикацию.
    sched.add_job(no_bids_notify_job, IntervalTrigger(hours=3), id="no_bids_notify")
    # Push outbox drain — каждые 30с. Короткий интервал оправдан: это не
    # тяжёлая джоба (LIMIT 50 строк, локальный SQLite), а retry-safety-net
    # для push, которые не ушли синхронным inline-путём — держать
    # пользователя без уведомления полчаса неприемлемо. max_instances=1 +
    # атомарный claim в process_pending_once защищают от наложения.
    sched.add_job(push_outbox_drain_job, IntervalTrigger(seconds=30), id="push_outbox_drain")
    sched.add_job(border_booking_reminders_job, IntervalTrigger(minutes=1), id="border_booking_reminders")
    sched.add_job(cgr_booking_monitor_job, IntervalTrigger(minutes=5), id="cgr_booking_monitor",
                  max_instances=1, coalesce=True, misfire_grace_time=120)
    # Hidden voice transcription: sequential by design (CPU/QA2 model limit),
    # with its own lease/retry state instead of delaying chat or push work.
    sched.add_job(voice_processing_drain_job, IntervalTrigger(seconds=10), id="voice_processing_drain")
    # GPS heartbeat staleness check — каждые 5 минут (порог staleness сам —
    # 20 минут, см. GPS_LOST_THRESHOLD_MINUTES), достаточно редко, чтобы не
    # быть busy-loop, достаточно часто, чтобы задержка обнаружения была мала
    # относительно самого порога.
    sched.add_job(gps_heartbeat_check_job, IntervalTrigger(minutes=5), id="gps_heartbeat_check")
    # Истёкшие записи скрываются при запросе; пакетная задача выполняет
    # физическую очистку независимо от открытия ленты пользователями.
    sched.add_job(external_freight_retention_job, IntervalTrigger(minutes=5), id="external_freight_retention")
    from services import external_freight_count_snapshots as count_snapshots

    if count_snapshots.enabled():
        sched.add_job(
            count_snapshots.refresh, IntervalTrigger(seconds=count_snapshots.REFRESH_SECONDS),
            id="external_freight_count_snapshots", next_run_time=datetime.now(timezone.utc),
        )
    sched.start()
    _scheduler = sched
    print("Scheduler started: TG-parse 6h, rescore monthly, DB backup hourly, reminders 10:00 Almaty, no-bids 3h, push-outbox-drain 30s, gps-heartbeat 5m, external-feed-retention 5m")
    return sched


def stop_scheduler():
    """Корректная остановка (FastAPI shutdown)."""
    global _scheduler, _lock_fh
    if _scheduler is not None:
        try:
            _scheduler.shutdown(wait=False)
        except Exception:
            pass
        _scheduler = None
    if _lock_fh is not None:
        try:
            _lock_fh.close()
        except Exception:
            pass
        _lock_fh = None


def run_scheduler_process():
    db.init_db()
    sched = start_scheduler()
    if sched is None:
        # Процесс без lock не исполняет даже первоначальный parser и не
        # остаётся живым с ложным впечатлением работающего scheduler.
        return 1
    # Первый запуск парсера сразу
    parse_telegram_job()
    try:
        while True:
            time.sleep(60)
    except KeyboardInterrupt:
        sched.shutdown()
    return 0


if __name__ == "__main__":
    raise SystemExit(run_scheduler_process())
