"""Отдельная QA2-доставка уже опубликованной очереди агента.

Источник открывается read-only. Telegram worker, его очередь/статусы не меняются.
Запускать oneshot таймером раз в минуту; секрет только в EnvironmentFile.
"""
import fcntl
import hashlib
import json
import os
import sqlite3
import time
from contextlib import closing
from datetime import datetime
from pathlib import Path
from urllib.parse import urlparse

from services.external_freight_classifier import classify_message, has_vehicle_supply_signal
from services.external_freight_import_adapter import ExternalFreightFeedAdapter
from services.external_freight_parser import apply_core_review, map_selected_messages, _phone_identity
from services.owned_telegram_feed import OWNED_SOURCE, map_owned_messages
from services.external_freight_retention import CARGO_RETENTION_SECONDS

# Scan the public 15-day lifetime so accepted records can receive edits/closures.
ACTIVE_SECONDS = CARGO_RETENTION_SECONDS
MAX_SCAN = 50
VEHICLE_RESERVE_LOOKAHEAD = 500
PARSER_REVISION = '20261101-core-fields-v17'
SQLITE_BUSY_RETRY_DELAYS_SECONDS = (0.5, 1.0, 2.0)


def elapsed_ms(start, end=None):
    # Общие границы миллисекунд сохраняют сумму неперекрывающихся этапов.
    finished = time.monotonic() if end is None else end
    return int(finished * 1000) - int(start * 1000)


def run_once_with_busy_retry(worker, *, sleep=None):
    """Retry a transient SQLite writer lock without dropping the outbox cycle."""
    if sleep is None:
        sleep = time.sleep
    retries = 0
    while True:
        try:
            result = worker.run_once()
            if retries:
                result = {**result, "busy_retries": retries}
            return result
        except sqlite3.OperationalError as exc:
            error_name = getattr(exc, "sqlite_errorname", None)
            if not (isinstance(error_name, str) and error_name.startswith("SQLITE_BUSY")
                    and retries < len(SQLITE_BUSY_RETRY_DELAYS_SECONDS)):
                raise
            sleep(SQLITE_BUSY_RETRY_DELAYS_SECONDS[retries])
            retries += 1


def validate_qa_target(api_url, *, state_path=None):
    # Старые вызовы и окружения остаются строго QA2. Боевой адрес требует
    # явного выбора и отдельного durable state; очередь QA2 не перенаправляется.
    target = os.getenv("EXTERNAL_FREIGHT_DEPLOYMENT_TARGET", "qa2").strip().lower()
    if target not in {"qa2", "production"}:
        raise ValueError("external_feed_target_required")
    parsed = urlparse(api_url)
    host = "urtruck.kz" if target == "production" else "qa2.urtruck.kz"
    if (parsed.scheme != "https" or parsed.hostname != host
            or parsed.port is not None or parsed.username or parsed.password
            or parsed.path not in {"", "/"} or parsed.query or parsed.fragment):
        raise ValueError("production_target_required" if target == "production" else "qa2_target_required")
    if target == "production":
        declared_root = Path("/home/ubuntu/urtruck/runtime/external-feed")
        root = Path("/home").resolve() / "ubuntu/urtruck/runtime/external-feed"
        state = Path(state_path).expanduser() if state_path else None
        if (declared_root.resolve() != root or state is None or not state.is_absolute() or state.resolve() == root
                or not state.resolve().is_relative_to(root)):
            raise ValueError("separate_production_state_required")


class PublishedQueueBridge:
    parser_revision = '20261101-core-fields-v12'
    parse = staticmethod(map_selected_messages)

    def __init__(self, source_path, adapter):
        self.source_path = Path(source_path).resolve()
        self.adapter = adapter
        if self.source_path == Path(adapter.db_path).resolve():
            raise ValueError("separate_state_required")
        validate_qa_target(adapter.api_url, state_path=adapter.db_path)
        with adapter._connect() as state:
            state.execute("""CREATE TABLE IF NOT EXISTS published_bridge_seen (
                destination_message INTEGER PRIMARY KEY)""")
            columns = {row["name"] for row in state.execute("PRAGMA table_info(published_bridge_seen)")}
            if "source_revision" not in columns:
                state.execute("ALTER TABLE published_bridge_seen ADD COLUMN source_revision TEXT")
            state.execute("""CREATE TABLE IF NOT EXISTS published_bridge_rejections (
                destination_message INTEGER PRIMARY KEY, reason TEXT NOT NULL)""")
            # Номер Telegram-публикации не уникален для исходной очереди.
            # Старые отметки неоднозначны: оставляем их для отката, а каждую
            # исходную строку пересверяем один раз через идемпотентный outbox.
            state.execute("""CREATE TABLE IF NOT EXISTS published_bridge_seen_v2 (
                source_queue_id INTEGER PRIMARY KEY, source_revision TEXT NOT NULL)""")
            state.execute("""CREATE TABLE IF NOT EXISTS published_bridge_rejections_v2 (
                source_queue_id INTEGER PRIMARY KEY, reason TEXT NOT NULL)""")

    def run_once(self):
        cycle_started = time.monotonic()
        if os.getenv("EXTERNAL_FREIGHT_IMPORT_ENABLED", "").lower() not in {"1", "true", "yes"}:
            return {"status": "disabled", "scanned": 0,
                    "bridge_duration_ms": 0,
                    "cycle_duration_ms": elapsed_ms(cycle_started)}
        if not self.adapter.importer_key:
            return {"status": "not_configured", "scanned": 0,
                    "bridge_duration_ms": 0,
                    "cycle_duration_ms": elapsed_ms(cycle_started)}
        lock_started = cycle_started
        with open(self.adapter.db_path + ".bridge.lock", "a") as lock:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                return {"status": "busy", "scanned": 0,
                        "lock_wait_ms": elapsed_ms(lock_started),
                        "bridge_duration_ms": 0,
                        "cycle_duration_ms": elapsed_ms(cycle_started)}
            try:
                acquired = time.monotonic()
                result = self._run_locked()
                finished = time.monotonic()
                result["lock_wait_ms"] = elapsed_ms(lock_started, acquired)
                result["bridge_duration_ms"] = elapsed_ms(acquired, finished)
                result["cycle_duration_ms"] = elapsed_ms(cycle_started, finished)
                return result
            finally:
                fcntl.flock(lock, fcntl.LOCK_UN)

    def _run_locked(self):
        selection_started = time.monotonic()
        now = self.adapter.clock()
        # Seen identities rather than a high-water cursor also cover delayed
        # reconciliation of a previously uncertain Telegram publication.
        with closing(sqlite3.connect(self.source_path.as_uri() + "?mode=ro", uri=True, timeout=2)) as source:
            source.row_factory = sqlite3.Row
            source.execute("ATTACH DATABASE ? AS bridge_state",
                           (Path(self.adapter.db_path).resolve().as_uri() + "?mode=ro",))
            # Хеш всех исходных полей замечает правку текста/контактов после ACK.
            source.create_function("bridge_revision", -1, lambda *values: hashlib.sha256(
                json.dumps(values, ensure_ascii=False, default=str).encode("utf-8")).hexdigest())
            source.create_function("bridge_kind", 1, lambda text: classify_message(
                text if isinstance(text, str) else "").get("kind") or "")
            columns = [row["name"] for row in source.execute("PRAGMA table_info(queue)")]
            arguments = ",".join('q."' + name.replace('"', '""') + '"' for name in columns)
            revision = f"bridge_revision({arguments})"
            revision_key = f"({revision} || ':{self.parser_revision}')"
            rows = source.execute(f"""SELECT q.*, {revision_key} AS bridge_source_revision FROM queue q
                WHERE status='published' AND destination_message>0
                AND source_date>? AND source_date<=?
                AND (q.source_date>? OR EXISTS (
                    SELECT 1 FROM bridge_state.selected_outbox o
                    WHERE o.source_id=CAST(q.source_id AS TEXT)
                      AND o.source_message_id=CAST(q.source_message AS TEXT)
                      AND o.delivered_at IS NOT NULL))
                AND NOT EXISTS (SELECT 1 FROM bridge_state.published_bridge_seen_v2 s
                                WHERE s.source_queue_id=q.id
                                AND s.source_revision={revision_key})
                ORDER BY CASE WHEN bridge_kind(q.text)='vehicle' THEN 0 ELSE 1 END,
                         q.source_date DESC,q.destination_message DESC,q.id DESC LIMIT ?""",
                (now - ACTIVE_SECONDS, now + 300, now - 86400, MAX_SCAN)).fetchall()
        source_scan_ms = elapsed_ms(selection_started)
        enqueued = rejected = review = 0
        enqueue_operations = []
        seen_updates = []
        parse_started = time.monotonic()
        for row in rows:
            try:
                records = self.parse(dict(row))
                for record in records:
                    apply_core_review(record)
                segment_ids = {record["segment_id"] for record in records}
                with self.adapter._connect() as state:
                    old = state.execute(
                        "SELECT payload FROM selected_outbox WHERE source_id=? AND source_message_id=?",
                        (str(row["source_id"]), str(row["source_message"]))).fetchall()
                # При редактировании/закрытии многосоставного поста закрываем
                # сегменты, которых больше нет в текущей версии публикации.
                for previous in old:
                    previous = json.loads(previous["payload"])
                    if previous["segment_id"] not in segment_ids and previous.get("status") == "active":
                        previous["status"] = "closed"
                        enqueue_operations.append(previous)
                for record in records:
                    # Подтверждённые публикации не прячем из-за неполных
                    # структурных полей: исходный текст остаётся доступен в карточке.
                    review += record["status"] == "review"
                    enqueue_operations.append(record)
            except (ValueError, TypeError, OverflowError):
                rejected += 1
                with self.adapter._connect() as state:
                    state.execute("INSERT OR REPLACE INTO published_bridge_rejections_v2 VALUES(?,?)",
                                  (row["id"], "invalid_source_record"))
            # Durable enqueue precedes acknowledgement: interrupted runs replay.
            seen_updates.append((row["id"], row["bridge_source_revision"]))
        parse_ms = elapsed_ms(parse_started)
        segment_outcomes = {"created": 0, "updated": 0, "unchanged": 0}
        write_started = time.monotonic()
        if enqueue_operations:
            outcomes = self.adapter.enqueue_many_with_outcomes(enqueue_operations)
            for outcome in outcomes:
                segment_outcomes[outcome] += 1
            enqueued = sum(segment_outcomes[key] for key in ("created", "updated"))
        outbox_write_ms = elapsed_ms(write_started)
        ack_started = time.monotonic()
        with self.adapter._connect() as state:
            state.executemany("""INSERT INTO published_bridge_seen_v2(source_queue_id,source_revision) VALUES(?,?)
                ON CONFLICT(source_queue_id) DO UPDATE SET source_revision=excluded.source_revision""", seen_updates)
        source_ack_ms = elapsed_ms(ack_started)
        flush_started = time.monotonic()
        delivery = self.adapter.flush_bounded()
        flush_duration_ms = elapsed_ms(flush_started)
        return {"status": delivery["status"], "scanned": len(rows), "segments": sum(segment_outcomes.values()),
                "segments_created": segment_outcomes["created"], "segments_updated": segment_outcomes["updated"],
                "segments_unchanged": segment_outcomes["unchanged"], "enqueued": enqueued,
                "review": review, "rejected": rejected, "sent": delivery.get("sent", 0),
                "attempted_records": delivery.get("attempted_records", 0),
                "api_accepted": delivery.get("api_accepted", delivery.get("sent", 0)),
                "confirmed_deliveries": delivery.get("confirmed_deliveries", 0),
                "review_accepted": delivery.get("review_accepted", 0),
                "api_request_count": delivery.get("api_request_count", 0),
                "api_duration_ms": delivery.get("api_duration_ms", 0),
                "batches_attempted": delivery.get("batches_attempted", 0),
                "pending": delivery.get("pending", self.adapter.pending_count()),
                "ready_pending": delivery.get("ready_pending", self.adapter.ready_pending_count(now)),
                "source_scan_ms": source_scan_ms, "parse_ms": parse_ms,
                "outbox_write_ms": outbox_write_ms, "source_ack_ms": source_ack_ms,
                "flush_ms": flush_duration_ms,
                "flush_cycle_duration_ms": delivery.get("cycle_duration_ms", flush_duration_ms),
                "terminal_expired": delivery.get("terminal_expired", self.adapter.terminal_expired_count()),
                "quarantined": delivery.get("quarantined", self.adapter.quarantined_count()),
                "expired_pending": delivery.get("expired_pending", self.adapter.expired_pending_count(now)),
                **({"error_type": delivery["error_type"]} if delivery.get("error_type") else {})}


class IncomingQueueBridge(PublishedQueueBridge):
    """Читает независимый вход той же очереди, не ожидая Telegram publication."""
    source_name = None
    mode = 'incoming'
    parser_revision = PARSER_REVISION
    parse = staticmethod(map_selected_messages)
    def __init__(self, source_path, adapter):
        super().__init__(source_path,adapter)
        with adapter._connect() as state:
            state.execute("""CREATE TABLE IF NOT EXISTS incoming_bridge_seen (
                source_queue_id INTEGER PRIMARY KEY, source_revision TEXT NOT NULL,
                processed_at REAL NOT NULL, reason TEXT NOT NULL)""")
            state.execute("""CREATE TABLE IF NOT EXISTS incoming_bridge_dedup (
                fingerprint TEXT PRIMARY KEY, identity TEXT NOT NULL, published_at REAL NOT NULL)""")
            state.execute('CREATE TABLE IF NOT EXISTS incoming_bridge_meta (key TEXT PRIMARY KEY,value TEXT NOT NULL)')
            for key, value in (('parser_revision', self.parser_revision), ('owned_source', OWNED_SOURCE)):
                current = state.execute('SELECT value FROM incoming_bridge_meta WHERE key=?', (key,)).fetchone()
                if current is None or current['value'] != value:
                    state.execute('''INSERT INTO incoming_bridge_meta(key,value) VALUES(?,?)
                        ON CONFLICT(key) DO UPDATE SET value=excluded.value''', (key, value))

    @staticmethod
    def fingerprint(record):
        normalized = " ".join(record["original_text"].casefold().split())
        # Older outbox rows may have the contact only in `contacts`; use it as
        # a fallback so parser-mode upgrades keep the same dedup identity.
        source_contacts = record.get('source_contacts') or record.get('contacts') or []
        contact_ids = {_phone_identity(contact) or str(contact).strip() for contact in source_contacts}
        value = [normalized, sorted(contact_ids)]
        return hashlib.sha256(json.dumps(value, ensure_ascii=False).encode()).hexdigest()

    def find_duplicate(self, fingerprint, now, pending_payloads=None, pending_dedup=None):
        with self.adapter._connect() as state:
            staged = (pending_dedup or {}).get(fingerprint)
            if staged and staged[1] > now-ACTIVE_SECONDS:
                identity = staged[0]
                record = (pending_payloads or {}).get(tuple(identity.rsplit('/', 2)))
                if record and record.get('status') == 'active' and self.fingerprint(record) == fingerprint:
                    return (identity,)
                pending_dedup.pop(fingerprint, None)
            duplicate = state.execute("SELECT identity FROM incoming_bridge_dedup WHERE fingerprint=? AND published_at>?",
                                      (fingerprint, now-ACTIVE_SECONDS)).fetchone()
            if not duplicate:
                return None
            parts = duplicate[0].rsplit('/', 2)
            identity = tuple(parts) if len(parts) == 3 else None
            record = (pending_payloads or {}).get(identity) if identity else None
            if record is None:
                row = state.execute('SELECT payload FROM selected_outbox WHERE source_id=? AND source_message_id=? AND segment_id=?', parts).fetchone() if identity else None
                record = json.loads(row['payload']) if row else None
            if record and record.get('status') == 'active' and self.fingerprint(record) == fingerprint:
                return duplicate
            state.execute('DELETE FROM incoming_bridge_dedup WHERE fingerprint=? AND identity=?', (fingerprint, duplicate[0]))
            return None

    def seed_dedup(self, now):
        # Учитываем durable outbox прежнего published-режима при переключении.
        with self.adapter._connect() as state:
            key = 'dedup_seed_v1:'+self.parser_revision
            if state.execute('SELECT 1 FROM incoming_bridge_meta WHERE key=?', (key,)).fetchone():
                return
            for previous in state.execute("SELECT payload FROM selected_outbox WHERE quarantined_at IS NULL AND json_extract(payload,'$.status')='active'").fetchall():
                previous=json.loads(previous["payload"])
                if previous.get("status")!="active":
                    continue
                try:
                    published=datetime.fromisoformat(previous["source_published_at"].replace("Z","+00:00")).timestamp()
                except (KeyError,TypeError,ValueError):
                    continue
                if published<=now-ACTIVE_SECONDS:
                    continue
                identity="/".join((previous["source_id"],previous["source_message_id"],previous["segment_id"]))
                fingerprint=self.fingerprint(previous)
                state.execute("INSERT OR IGNORE INTO incoming_bridge_dedup VALUES(?,?,?)",(fingerprint,identity,published))
            state.execute('INSERT INTO incoming_bridge_meta VALUES(?,?)', (key, 'complete'))

    def _run_locked(self):
        selection_started=time.monotonic()
        now=self.adapter.clock()
        # При переходе со старого режима сначала восстановить дедупликацию
        # уже доставленных активных карточек. Без этого первая новая запись
        # могла повторно опубликовать существующее объявление.
        self.seed_dedup(now)
        with closing(sqlite3.connect(self.source_path.as_uri()+"?mode=ro",uri=True,timeout=2)) as source:
            source.row_factory=sqlite3.Row
            source.execute("ATTACH DATABASE ? AS bridge_state",(Path(self.adapter.db_path).resolve().as_uri()+"?mode=ro",))
            unseen="""NOT EXISTS(SELECT 1 FROM bridge_state.incoming_bridge_seen s
                  WHERE s.source_queue_id=q.id AND s.source_revision=q.revision || ':' || ?)"""
            query=f"""SELECT q.* FROM app_messages q
                WHERE source_date>? AND source_date<=? AND {unseen}
                AND (q.source_date>? OR EXISTS (
                    SELECT 1 FROM bridge_state.selected_outbox o
                    WHERE o.source_id=CAST(q.source_id AS TEXT)
                      AND o.source_message_id=CAST(q.source_message AS TEXT)
                      AND o.delivered_at IS NOT NULL))"""
            # Свежий поток не ждёт первоначальную загрузку, старый хвост тоже продвигается.
            # Историческая загрузка имеет новый updated_at, но не должна вытеснять
            # свежие исходные публикации. Правки/старый хвост обслуживаются ниже.
            arguments = (now-ACTIVE_SECONDS,now+300,self.parser_revision,now-86400)
            if self.source_name:
                query += ' AND lower(q.source)=?'
                arguments += (self.source_name.lower(),)
            else:
                # Подготовленный собственный поток включается отдельным режимом.
                # Его сбор до переключения не создаёт параллельные карточки.
                query += ' AND lower(q.source)<>?'
                arguments += (OWNED_SOURCE.lower(),)
            # Keep the vehicle reserve, but never run Python classification
            # inside SQLite over the full 15-day public window. QA2 measured 137-146s
            # in source_scan for only 50 selected rows because the UDF was
            # evaluated before LIMIT. Classify a bounded recent window in Python;
            # offers from the rest of the 15-day window still progress through
            # the indexed oldest-first scan.
            vehicle_lookahead=source.execute(
                query+" ORDER BY source_date DESC,updated_at DESC,id DESC LIMIT ?",
                (*arguments,VEHICLE_RESERVE_LOOKAHEAD)).fetchall()
            vehicles=[row for row in vehicle_lookahead
                      if has_vehicle_supply_signal(row["text"] or "")][:10]
            newest=source.execute(query+" ORDER BY source_date DESC,updated_at DESC,id DESC LIMIT 10",arguments).fetchall()
            # Backfill in publication order. app_messages_published covers
            # source_date/updated_at/id; ordering by updated_at alone forced a
            # temp sort over the entire active history on every short QA2 tick.
            oldest=source.execute(query+" ORDER BY source_date ASC,updated_at ASC,id ASC LIMIT ?",(*arguments,MAX_SCAN)).fetchall()
            unique={row["id"]:row for row in vehicles+newest+oldest}
            rows=list(unique.values())[:MAX_SCAN]
        source_scan_ms=elapsed_ms(selection_started)
        enqueued=review=rejected=duplicates=0
        enqueue_operations=[]
        pending_payloads={}
        pending_dedup={}
        seen_updates=[]
        def enqueue_segment(record):
            identity=(str(record["source_id"]),str(record["source_message_id"]),str(record.get("segment_id") or "0"))
            enqueue_operations.append(record)
            pending_payloads[identity]=record
        active_by_kind = {'cargo': 0, 'vehicle': 0}
        reasons={}
        parse_started=time.monotonic()
        for row in rows:
            raw=dict(row)
            deleted_source = self.mode == "owned" and str(raw.get("text", "")).strip().casefold() == "заявка закрыта"
            reason="accepted"
            review_reasons=[]
            try:
                # A deletion tombstone is control data, not an incomplete listing.
                # Process it by closing the previous segments below instead of
                # trying to parse it as a new listing with missing route fields.
                records=[] if deleted_source else self.parse(raw)
                for record in records:
                    # Run only after segmentation and safe footer-contact
                    # attribution, immediately before the durable outbox.
                    apply_core_review(record)
                with self.adapter._connect() as state:
                    old=state.execute("SELECT payload FROM selected_outbox WHERE source_id=? AND source_message_id=?",
                                      (str(row["source_id"]),str(row["source_message"]))).fetchall()
                old_payloads=[json.loads(previous["payload"]) for previous in old]
                existing_active_segments={previous["segment_id"] for previous in old_payloads
                                           if previous.get("status")=="active"}
                accepted_segment_ids=set()
                duplicate_records=0
                for record in records:
                    if record["status"] == "active":
                        fingerprint=self.fingerprint(record)
                        duplicate=self.find_duplicate(fingerprint,now,pending_payloads,pending_dedup)
                        if duplicate:
                            duplicate_parts=duplicate[0].rsplit("/",2)
                            same_source=(len(duplicate_parts)==3 and duplicate_parts[0]==str(record["source_id"]))
                            # Новый пост автора остаётся отдельной публикацией,
                            # даже если в той же ленте уже есть такой же текст.
                            # Но правка ранее активного поста в дубль закрывает
                            # старую карточку и не создаёт вторую.
                            if (self.mode != "owned" and same_source
                                    and record["segment_id"] not in existing_active_segments):
                                duplicate=None
                        if duplicate:
                            duplicates+=1
                            duplicate_records+=1
                            continue
                        # Дедупликация действует и между строками, выбранными
                        # в одном пакете, до записи индекса в SQLite.
                        identity="/".join((str(record["source_id"]),str(record["source_message_id"]),str(record.get("segment_id") or "0")))
                        try:
                            published=datetime.fromisoformat(str(record["source_published_at"]).replace("Z","+00:00")).timestamp()
                        except (KeyError,TypeError,ValueError):
                            published=now
                        pending_payloads[tuple(identity.rsplit("/",2))]=record
                        pending_dedup[fingerprint]=(identity,published)
                    accepted_segment_ids.add(record["segment_id"])
                    identity="/".join((record["source_id"],record["source_message_id"],record["segment_id"]))
                    if record["status"]=="review":
                        review+=1
                        review_reasons.append(record.get("review_reason") or "unresolved_direction")
                    enqueue_segment(record)
                # Удалённые блоки и блоки, изменённые в точный дубль другой
                # активной карточки, закрываем у прежнего источника. Сами
                # данные сохраняются в outbox для идемпотентной доставки.
                for previous in old_payloads:
                    if previous["segment_id"] not in accepted_segment_ids and previous.get("status")=="active":
                        previous["status"]="closed"
                        if deleted_source:
                            previous["original_text"] = "Исходное объявление удалено"
                            previous.pop("source_text", None)
                            previous["contacts"] = []
                            previous["source_contacts"] = []
                        enqueue_segment(previous)
                if duplicate_records:
                    reason="duplicate"
            except (ValueError,TypeError,OverflowError):
                rejected+=1;reason="invalid_source_record"
            if review_reasons:
                review_reason="|".join(sorted(set(review_reasons)))
                reason=("partial_review:" if reason not in {"accepted", "invalid_source_record"} else "review:")+review_reason
            # ACK разбора только после durable enqueue; HTTP ACK хранится отдельно.
            seen_updates.append((row["id"],row["revision"]+":"+self.parser_revision,self.adapter.clock(),reason))
            reasons[reason]=reasons.get(reason,0)+1
        parse_ms=elapsed_ms(parse_started)
        segment_outcomes={"created":0,"updated":0,"unchanged":0}
        write_started=time.monotonic()
        if enqueue_operations:
            outcomes=self.adapter.enqueue_many_with_outcomes(enqueue_operations)
            for record,outcome in zip(enqueue_operations,outcomes):
                segment_outcomes[outcome]+=1
                if outcome in {"created","updated"}:
                    enqueued+=1
                    if record.get("status")=="active":active_by_kind[record["kind"]]+=1
        outbox_write_ms=elapsed_ms(write_started)
        # Mark source rows only after every corresponding outbox write is durable.
        ack_started=time.monotonic()
        with self.adapter._connect() as state:
            state.executemany("INSERT OR REPLACE INTO incoming_bridge_dedup VALUES(?,?,?)",
                              [(fingerprint,identity,published) for fingerprint,(identity,published) in pending_dedup.items()])
            state.executemany("INSERT OR REPLACE INTO incoming_bridge_seen VALUES(?,?,?,?)",seen_updates)
        source_ack_ms=elapsed_ms(ack_started)
        flush_started=time.monotonic()
        delivery=self.adapter.flush_bounded()
        flush_duration_ms=elapsed_ms(flush_started)
        return {**delivery,"scanned":len(rows),"segments":sum(segment_outcomes.values()),
                "segments_created":segment_outcomes["created"],"segments_updated":segment_outcomes["updated"],
                "segments_unchanged":segment_outcomes["unchanged"],"enqueued":enqueued,"review":review,
                "rejected":rejected,"duplicates":duplicates,"reasons":reasons,"mode":self.mode,
                "source_scan_ms":source_scan_ms,"parse_ms":parse_ms,"outbox_write_ms":outbox_write_ms,
                "source_ack_ms":source_ack_ms,"flush_ms":flush_duration_ms,
                "api_request_count":delivery.get("api_request_count",0),
                "api_duration_ms":delivery.get("api_duration_ms",0),
                "batches_attempted":delivery.get("batches_attempted",0),
                "flush_cycle_duration_ms":delivery.get("cycle_duration_ms",flush_duration_ms),
                "vehicle_candidates":len(vehicles), "enqueued_active_by_kind":active_by_kind,
                "expired_pending": delivery.get("expired_pending", self.adapter.expired_pending_count(now))}


class OwnedTelegramQueueBridge(IncomingQueueBridge):
    """Только посты собственного чата, включая сообщения его участников."""
    source_name = OWNED_SOURCE
    mode = 'owned'
    parser_revision = PARSER_REVISION
    parse = staticmethod(map_owned_messages)

    @staticmethod
    def fingerprint(record):
        # A selection's shared footer is absent from earlier original_text blocks.
        # Effective contacts therefore participate in owned-only deduplication.
        value = [" ".join(record["original_text"].casefold().split()),
                 sorted(set(record.get("contacts") or [])), sorted(set(record.get('source_contacts') or []))]
        return hashlib.sha256(json.dumps(value, ensure_ascii=False).encode()).hexdigest()

    def find_duplicate(self, fingerprint, now, pending_payloads=None, pending_dedup=None):
        duplicate = super().find_duplicate(fingerprint, now, pending_payloads, pending_dedup)
        if not duplicate:
            return None
        source_id, message_id, segment_id = duplicate[0].rsplit("/", 2)
        # Collector may commit an edit after seed_dedup's read snapshot. Verify
        # the owner's actual current content before permanently ACKing a duplicate.
        with closing(sqlite3.connect(self.source_path.as_uri()+"?mode=ro",uri=True,timeout=2)) as source:
            source.row_factory = sqlite3.Row
            raw = source.execute("SELECT * FROM app_messages WHERE source_id=? AND source_message=? "
                                 "AND lower(source)=? AND source_date>? AND source_date<=?",
                                 (source_id, message_id, self.source_name.lower(), now-ACTIVE_SECONDS, now+300)).fetchone()
        if raw:
            try:
                signature = tuple(raw)
                key = (source_id, message_id)
                cached = self._dedup_source_cache.get(key)
                if cached is None or cached[0] != signature:
                    records = self.parse(dict(raw))
                    fingerprints = {(record['segment_id'], self.fingerprint(record))
                                    for record in records if record['status'] == 'active'}
                    if len(self._dedup_source_cache) >= MAX_SCAN:
                        self._dedup_source_cache.clear()
                    self._dedup_source_cache[key] = (signature, fingerprints)
                else:
                    fingerprints = cached[1]
            except (ValueError, TypeError, OverflowError):
                fingerprints = set()
            if (segment_id, fingerprint) in fingerprints:
                return duplicate
        with self.adapter._connect() as state:
            state.execute("DELETE FROM incoming_bridge_dedup WHERE fingerprint=? AND identity=?",
                          (fingerprint, duplicate[0]))
        return None

    def seed_dedup(self, now):
        # Существующий find_duplicate проверяет актуальный исходник владельца
        # при каждом совпадении. Поэтому полный rebuild на каждом тике не нужен.
        super().seed_dedup(now)

    def __init__(self, source_path, adapter):
        # Старый outbox может ещё содержать недоставленные чужие посты.
        # Не отправлять их под видом собственного потока и не удалять при переходе.
        with adapter._connect() as state:
            foreign = state.execute("SELECT 1 FROM selected_outbox WHERE COALESCE(lower(json_extract(payload,'$.origin_source')),'')<>? LIMIT 1", (OWNED_SOURCE.lower(),)).fetchone()
            if foreign:
                raise ValueError('owned_source_requires_separate_adapter_state')
        super().__init__(source_path, adapter)
        # Проверка каждого блока по-прежнему читает актуальный исходник; повторный
        # разбор нужен только при изменении содержимого, а не для каждого маршрута.
        self._dedup_source_cache = {}


def main():
    stage = "configuration"
    try:
        if os.getenv("EXTERNAL_FREIGHT_IMPORT_ENABLED", "").lower() not in {"1", "true", "yes"}:
            print(json.dumps({"status": "disabled"}))
            return 0
        source = os.getenv("EXTERNAL_FREIGHT_SOURCE_DB", "")
        state = os.getenv("EXTERNAL_FREIGHT_ADAPTER_DB", "")
        if not source or not state:
            raise ValueError("explicit_source_and_state_required")
        # Отклоняем ошибочный target/state до открытия SQLite адаптером.
        validate_qa_target(os.getenv("EXTERNAL_FREIGHT_API_URL", ""), state_path=state)
        os.umask(0o077)
        # Никаких ключей/контактов/текстов в аргументах процесса или stdout.
        mode = os.getenv("EXTERNAL_FREIGHT_SOURCE_MODE", 'published')
        workers = {'incoming': IncomingQueueBridge, 'published': PublishedQueueBridge, 'owned': OwnedTelegramQueueBridge}
        if mode not in workers:
            raise ValueError('invalid_source_mode')
        stage = "adapter_initialization"
        adapter = ExternalFreightFeedAdapter()
        stage = "bridge_initialization"
        worker = workers[mode](source, adapter)
        stage = "bridge_cycle"
        result = run_once_with_busy_retry(worker)
        print(json.dumps(result, sort_keys=True))
        return 0 if result["status"] in {
            "delivered", "terminalized", "idle", "busy", "budget_exhausted", "disabled",
        } else 1
    except (ValueError, OSError, sqlite3.Error) as exc:
        # Only safe diagnostic metadata is emitted. Exception text can contain
        # paths or request details, so it is intentionally excluded.
        diagnostic = {"status": "bridge_configuration_or_source_error",
                      "failure_stage": stage, "error_type": type(exc).__name__}
        sqlite_error = getattr(exc, "sqlite_errorname", None)
        if isinstance(exc, sqlite3.Error) and isinstance(sqlite_error, str) and sqlite_error.startswith("SQLITE_"):
            diagnostic["sqlite_error"] = sqlite_error
        print(json.dumps(diagnostic, sort_keys=True))
        raise


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (ValueError, OSError, sqlite3.Error):
        raise SystemExit(1)
