"""План пополнения внешней TEST-ленты из публичного снимка. Только JSON на stdin, без записи."""

import argparse
import json
import re
import sys
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "backend"))

from database import external_freight_dal as dal
from services.external_freight_parser import apply_core_review, map_selected_messages
from services.external_freight_retention import within_retention


def identity(row):
    if not isinstance(row, dict):
        raise ValueError("invalid_row")
    key = tuple(row.get(field) for field in ("source_id", "source_message_id", "segment_id"))
    for value, limit in zip(key, (120, 160, 80)):
        if (not isinstance(value, str) or not value or len(value) > limit
                or value != value.strip() or "\0" in value):
            raise ValueError("invalid_identity")
    return key


def timestamp(value):
    if not isinstance(value, str):
        raise ValueError("missing_date")
    parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if parsed.tzinfo is None:
        raise ValueError("missing_timezone")
    return parsed.astimezone(timezone.utc)


def normalized_text(row):
    text = row.get("original_text")
    if not isinstance(text, str) or not text.strip() or len(text) > dal.MAX_TEXT:
        raise ValueError("invalid_text")
    return " ".join(text.casefold().split())


def plan(snapshot, allowed_sources):
    """Возвращает только новые записи контракта импортёра и обезличенные итоги."""
    if not isinstance(snapshot, dict) or not all(
        isinstance(snapshot.get(key), list) for key in ("public", "test", "expired_fingerprints")
    ):
        raise ValueError("incomplete_snapshot")
    expired = set(snapshot["expired_fingerprints"])
    if not all(isinstance(key, str) and re.fullmatch("[0-9a-f]{64}", key) for key in expired):
        raise ValueError("invalid_tombstones")

    # Нужен полный индекс TEST, включая закрытые, скрытые и недатированные строки.
    # Неполноценный ключ цели не даёт доказать отсутствие записи.
    existing = {}
    matches = Counter()
    for row in snapshot["test"]:
        key = identity(row)
        existing.setdefault(key[:2], []).append(key)
        if "source_published_at" not in row:
            raise ValueError("incomplete_target")
        date = row["source_published_at"]
        matches[normalized_text(row), timestamp(date) if date is not None else None] += 1

    skipped = Counter()
    candidates = []
    messages = Counter()
    publications = Counter()
    now = datetime.now(timezone.utc)
    for row in snapshot["public"]:
        if (not isinstance(row, dict) or not isinstance(row.get("source_id"), str)
                or not isinstance(row.get("origin_source"), str)
                or not re.fullmatch(r"@?[A-Za-z][A-Za-z0-9_]{4,31}", row["origin_source"])
                or (row["source_id"], row["origin_source"]) not in allowed_sources):
            skipped["unapproved_source"] += 1
            continue
        try:
            key = identity(row)
            messages[key[:2]] += 1
            publication = normalized_text(row), timestamp(row.get("source_published_at"))
            publications[publication] += 1
        except (ValueError, OverflowError):
            skipped["invalid_identity_text_or_date"] += 1
            continue
        candidates.append((row, key, publication))

    records = []
    for row, key, publication in candidates:
        text, published = publication
        kind = row.get("kind")
        previous = existing.get(key[:2], [])
        if (kind not in ("cargo", "vehicle") or row.get("status") != "active"
                or row.get("created_by") or row.get("owner_id") or "[ar-141-acceptance]" in text):
            skipped["not_public_active"] += 1
        elif (messages[key[:2]] > 1 or publications[publication] > 1
              or len(previous) > 1 or matches[publication] > 1 or matches[text, None]):
            skipped["ambiguous"] += 1
        elif previous and key not in previous:
            skipped["ambiguous_segment"] += 1
        elif previous:
            skipped["existing_identity"] += 1
        elif matches[publication]:
            # Совпадение текста и времени при другом ключе запрещает вставку.
            # Оно не даёт права связать или обновить карточку.
            skipped["public_overlap"] += 1
        elif dal._source_fingerprint(*key) in expired:
            skipped["previously_expired"] += 1
        elif published > now or not within_retention(published, kind, now):
            skipped["outside_window"] += 1
        else:
            try:
                if timestamp(row.get("expires_at")) <= now:
                    skipped["source_expired"] += 1
                    continue
                # Не копируем ID, владельца, контакты профиля, закладки и служебные
                # поля. Заново разбираем публичный текст штатным парсером моста.
                parts = map_selected_messages({
                    "source_id": key[0], "source_message_id": key[1],
                    "origin_source": row["origin_source"],
                    "source_published_at": row["source_published_at"],
                    "original_text": row["original_text"],
                })
                if len(parts) != 1 or identity(parts[0]) != key:
                    skipped["ambiguous_segment"] += 1
                    continue
                record = apply_core_review(parts[0])
                if (record["kind"] != kind or record.get("review_reason")
                        or dal.normalize_record(record)["status"] != "active"):
                    skipped["classification_conflict"] += 1
                    continue
                records.append(record)
            except (ValueError, OverflowError):
                skipped["invalid_record"] += 1

    return records, {
        "mode": "dry_run", "scanned": len(snapshot["public"]),
        "would_create": {kind: sum(r["kind"] == kind for r in records) for kind in ("cargo", "vehicle")},
        "skipped": dict(skipped),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--allow-source", nargs=2, action="append", required=True,
                        metavar=("ID", "NAME"), help="Согласованные source_id и origin_source")
    args = parser.parse_args()
    try:
        _, report = plan(json.load(sys.stdin), {tuple(pair) for pair in args.allow_source})
    except (ValueError, TypeError, OverflowError):
        parser.error("Некорректный снимок. План не сформирован.")
    print(json.dumps(report, sort_keys=True))


if __name__ == "__main__":
    main()
