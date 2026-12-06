"""Сверка двух снимков внешней ленты. Только чтение, без текстов и контактов."""
import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
import sqlite3


def audit(primary_path, qa_path, at=None):
    primary, qa = Path(primary_path).resolve(strict=True), Path(qa_path).resolve(strict=True)
    instant = at or datetime.now(timezone.utc).isoformat()
    datetime.fromisoformat(instant.replace('Z', '+00:00'))
    with sqlite3.connect(primary.as_uri() + '?mode=ro', uri=True, timeout=5) as conn:
        conn.execute('PRAGMA query_only=ON')
        conn.execute('ATTACH DATABASE ? AS qa', (qa.as_uri() + '?mode=ro',))
        rule = "kind='cargo' AND status='active' AND expires_at>?"
        pcount = conn.execute('SELECT COUNT(*) FROM external_freight_items WHERE '+rule, (instant,)).fetchone()[0]
        qcount = conn.execute('SELECT COUNT(*) FROM qa.external_freight_items WHERE '+rule, (instant,)).fetchone()[0]
        common = conn.execute('''SELECT COUNT(*) FROM external_freight_items p
            JOIN qa.external_freight_items q ON q.source_id=p.source_id
              AND q.source_message_id=p.source_message_id AND q.segment_id=p.segment_id
            WHERE p.kind='cargo' AND p.status='active' AND p.expires_at>?
              AND q.kind='cargo' AND q.status='active' AND q.expires_at>?''', (instant,instant)).fetchone()[0]
        return {'checked_at': instant, 'kind': 'cargo', 'filters': {'status':'active','expiry_after':instant},
                'primary_count':pcount, 'qa_count':qcount, 'common_source_records':common,
                'only_primary':pcount-common, 'only_qa':qcount-common,
                'mode':'read_only', 'api_verified':False}


if __name__ == '__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--primary',required=True)
    parser.add_argument('--qa',required=True)
    parser.add_argument('--at')
    args=parser.parse_args()
    print(json.dumps(audit(args.primary,args.qa,args.at),ensure_ascii=False,indent=2))
