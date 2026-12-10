"""Сверка закладок перед откатом тестового зеркала.

Вызывать только на проверенной копии после остановки писателей и создания
резервной копии. Любое неоднозначное состояние прерывает всю транзакцию.
"""

from pathlib import Path
import sqlite3


def reconcile(root, legacy, mirror, state, *, environment):
    root = Path(root).resolve(strict=True)
    paths = [Path(p).resolve(strict=True) for p in (legacy, mirror, state)]
    if environment not in {'test', 'qa', 'qa2', 'staging'} or root == Path('/'):
        raise ValueError('test_environment_required')
    if environment != 'test' and root != Path('/home/ubuntu/urtruck-qa2'):
        raise ValueError('unapproved_qa_root')
    if any(root not in p.parents or not p.is_file() for p in paths):
        raise ValueError('database_outside_test_root')
    if any(paths[i].samefile(paths[j]) for i in range(3) for j in range(i + 1, 3)):
        raise ValueError('database_alias')
    legacy, mirror, state = paths
    if environment != 'test' and (
        legacy != root / 'runtime' / 'external-freight.sqlite3'
        or state.parent != root / 'runtime'
        or root / 'feed-releases' not in mirror.parents
    ):
        raise ValueError('unapproved_qa_database_paths')
    c = sqlite3.connect(str(legacy), uri=True, timeout=5)
    try:
        c.execute('PRAGMA foreign_keys=ON')
        c.execute('ATTACH DATABASE ? AS snapshot', (mirror.as_uri() + '?mode=ro',))
        c.execute('ATTACH DATABASE ? AS mirror_state', (state.as_uri() + '?mode=ro',))
        c.execute('BEGIN IMMEDIATE')
        migration = c.execute("SELECT value FROM mirror_state.mirror_metadata WHERE key='legacy_bookmarks_migrated'").fetchone()
        if migration != ('1',):
            raise ValueError('bookmark_migration_not_confirmed')
        if c.execute("SELECT 1 FROM mirror_state.sqlite_master WHERE type='table' AND name='legacy_bookmark_baseline'").fetchone() is None:
            raise ValueError('bookmark_baseline_missing')
        if c.execute("SELECT value FROM mirror_state.mirror_metadata WHERE key='legacy_bookmark_baseline_complete'").fetchone() != ('1',):
            raise ValueError('bookmark_baseline_missing')
        legacy_rows = set(c.execute('SELECT owner_id,item_id,saved_at FROM main.external_freight_bookmarks'))
        baseline_rows = set(c.execute('SELECT owner_id,item_id,saved_at FROM mirror_state.legacy_bookmark_baseline'))
        state_rows = set(c.execute('SELECT owner_id,item_id,saved_at FROM mirror_state.external_freight_bookmarks'))
        # После успешного отката повторный запуск безопасен. Иначе исходная
        # база должна в точности соответствовать зафиксированному состоянию.
        if legacy_rows == state_rows:
            c.rollback()
            return {'bookmarks_added': 0, 'bookmarks_removed': 0}
        if legacy_rows != baseline_rows:
            raise ValueError('legacy_bookmark_changed')
        removed = baseline_rows - state_rows
        for owner, item_id, saved_at in removed:
            c.execute('DELETE FROM main.external_freight_bookmarks WHERE owner_id=? AND item_id=? AND saved_at=?', (owner, item_id, saved_at))
        columns = [r[1] for r in c.execute('PRAGMA main.table_info(external_freight_items)')]
        mirror_columns = [r[1] for r in c.execute('PRAGMA snapshot.table_info(external_freight_items)')]
        if columns != mirror_columns or not {'id', 'kind', 'status'} <= set(columns):
            raise ValueError('snapshot_schema_mismatch')
        additions = c.execute('''SELECT s.owner_id,s.item_id,s.saved_at,s.kind
            FROM mirror_state.external_freight_bookmarks s
            LEFT JOIN main.external_freight_bookmarks b ON b.owner_id=s.owner_id AND b.item_id=s.item_id
            WHERE b.item_id IS NULL''').fetchall()
        for owner, item_id, saved_at, kind in additions:
            if kind not in {'cargo', 'vehicle'}:
                raise ValueError('bookmark_kind_invalid')
            item = c.execute('SELECT kind FROM main.external_freight_items WHERE id=?', (item_id,)).fetchone()
            if item and item[0] != kind:
                raise ValueError('legacy_kind_conflict')
            if not item:
                row = c.execute('SELECT * FROM snapshot.external_freight_items WHERE id=? AND kind=?', (item_id, kind)).fetchone()
                if row is None:
                    raise ValueError('snapshot_item_missing')
                values = list(row)
                # Карточка доступна владельцу по закладке, но не возвращается в старую общую выдачу.
                values[columns.index('status')] = 'expired'
                c.execute('INSERT INTO main.external_freight_items VALUES (' + ','.join('?' for _ in values) + ')', values)
                c.execute('''INSERT OR IGNORE INTO main.external_freight_item_body_types
                    SELECT * FROM snapshot.external_freight_item_body_types WHERE item_id=?''', (item_id,))
            c.execute('INSERT INTO main.external_freight_bookmarks(owner_id,item_id,saved_at) VALUES(?,?,?)', (owner, item_id, saved_at))
        if c.execute('PRAGMA main.foreign_key_check').fetchone():
            raise ValueError('legacy_foreign_key_error')
        c.commit()
        return {'bookmarks_added': len(additions), 'bookmarks_removed': len(removed)}
    except Exception:
        c.rollback()
        raise
    finally:
        c.close()
