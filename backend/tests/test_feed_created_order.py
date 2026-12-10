import sqlite3

from api.marketplace import _public_search_filters


def test_auto_extension_does_not_promote_old_listing_across_pages():
    _, _, order = _public_search_filters(
        table='cargos', date_column='pickup_date', item_type='cargo',
        date_from='', date_to='', min_price=None, max_price=None,
        currency='', sort_by='newest', saved_only=False, authorization=None,
    )
    db = sqlite3.connect(':memory:')
    db.execute('CREATE TABLE cargos (id TEXT, created_at TEXT, published_at TEXT)')
    db.executemany('INSERT INTO cargos VALUES (?, ?, ?)', [
        ('old', '2026-10-01 10:00:00', '2026-12-10 10:00:00'),
        ('new', '2026-12-09 10:00:00', '2026-12-09 10:00:00'),
        ('same', '2026-12-09 10:00:00', '2026-12-09 10:00:00'),
    ])
    pages = [db.execute(f'SELECT id FROM cargos ORDER BY {order} LIMIT 1 OFFSET ?', (i,)).fetchone()[0] for i in range(3)]
    assert pages == ['same', 'new', 'old']
