import importlib.util
import json
import os
import sqlite3
from datetime import datetime, timedelta, timezone
from pathlib import Path

from services.external_freight_parser import map_selected_messages, map_selected_message
from services.external_freight_classifier import classify_message
from services.external_freight_queue_bridge import IncomingQueueBridge
from services.external_freight_import_adapter import ExternalFreightFeedAdapter


def raw(text, **extra):
    return dict(source='public_channel', source_id='12345', source_message=88,
                source_date=datetime.now(timezone.utc).timestamp(), text=text, **extra)


def test_need_machine_is_cargo_empty_container_is_not_vehicle():
    for text in ['Нужна машина\nАлматы → Москва', 'Нужны 2 машины\nАлматы → Москва',
                 'Груз: порожние контейнеры\nАлматы → Москва']:
        assert classify_message(text)['kind'] == 'cargo'
    assert classify_message('Есть свободная машина\nАлматы → Москва')['kind'] == 'vehicle'
    assert classify_message('Жүк керек\nАлматы → Москва')['kind'] == 'vehicle'


def test_freight_channel_shorthand_for_axles_and_capacity_is_cargo():
    assert classify_message('Алашанькоу — Ташкент\nНужен 6️⃣ ось тандем\n26,5 тонна\nADR')['kind'] == 'cargo'
    assert classify_message('Алашанькоу — Воронеж\nНужен 92/96/105 куб\n22,3 тонна')['kind'] == 'cargo'
    assert classify_message('Алматы — Ташкент\nОборудование\n22 тонны\nТент')['kind'] == 'cargo'
    assert classify_message('Есть свободная машина\nАлматы → Ташкент\n22 тонны\nТент')['kind'] == 'vehicle'


def test_cargo_ad_without_structured_route_stays_visible_with_source_text():
    item = map_selected_message(raw('Бахты Барнаул груз готов\nСрочно нужен тент\n8️⃣7️⃣0️⃣0️⃣'))
    assert item['kind'] == 'cargo' and item['status'] == 'active'
    assert item['origin'] is None and item['destination'] is None
    assert item['original_text'].startswith('Бахты Барнаул')


def test_separate_blocks_do_not_borrow_price_phone_or_direction():
    text='1. Алматы → Москва\nГруз: шины\n1500 USD\n+77001234567\n2. Астана → Бишкек\nЕсть свободная машина'
    a,b=map_selected_messages(raw(text, phones=['+79999999999']))
    assert (a['kind'],a['origin'],a['destination'],a['amount'])==('cargo','Алматы','Москва',1500)
    assert a['contacts']==['+77001234567']
    assert (b['kind'],b['origin'],b['destination'],b['amount'])==('vehicle','Астана','Бишкек',None)
    assert b['contacts']==[]
    assert (a['segment_id'],b['segment_id'])==('block-1','block-2')


def test_route_first_blocks_and_missing_contact_allowed():
    a,b=map_selected_messages(raw('Алматы → Москва\nГруз: шины\nАстана → Бишкек\nГруз: доски'))
    assert a['cargo_name']=='шины' and b['cargo_name']=='доски'
    assert a['status']==b['status']=='active'
    assert a['contacts']==b['contacts']==[]


def test_partial_direction_is_not_fabricated():
    item=map_selected_message(raw('Есть свободная машина\nНахожусь: Алматы'))
    assert item['origin']=='Алматы' and item['destination'] is None
    assert item['status']=='active'


def collector():
    path=next(parent/'ops/telegram-feed/feed.py' for parent in Path(__file__).parents if (parent/'ops/telegram-feed/feed.py').exists())
    spec=importlib.util.spec_from_file_location('continuous_collector',path)
    module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
    return module


def test_collector_restricts_existing_state_database_and_sidecars(tmp_path):
    m=collector()
    root=tmp_path/'collector'
    state=root/'state'
    state.mkdir(parents=True,mode=0o755)
    path=state/'feed.sqlite3'
    raw=sqlite3.connect(path)
    try:
        raw.execute('PRAGMA journal_mode=WAL')
        raw.execute('CREATE TABLE sample (value TEXT)')
        raw.execute("INSERT INTO sample VALUES ('private')")
        raw.commit()
        for candidate in (path,Path(f'{path}-wal'),Path(f'{path}-shm')):
            assert candidate.exists()
            candidate.chmod(0o644)
        state.chmod(0o755)
        m.ROOT=root
        db=m.database()
        try:
            assert db.execute('SELECT value FROM sample').fetchone()[0]=='private'
            assert state.stat().st_mode & 0o777 == 0o700
            for candidate in (path,Path(f'{path}-wal'),Path(f'{path}-shm')):
                assert candidate.stat().st_mode & 0o777 == 0o600
        finally:
            db.close()
    finally:
        raw.close()


def test_collector_creates_private_sidecars_with_permissive_umask(tmp_path):
    m=collector()
    root=tmp_path/'collector-new'
    root.mkdir()
    m.ROOT=root
    path=root/'state/feed.sqlite3'
    previous_umask=os.umask(0o022)
    try:
        db=m.database()
        try:
            db.execute('CREATE TABLE sample (value TEXT)')
            db.execute("INSERT INTO sample VALUES ('private')")
            db.commit()
            for candidate in (path,Path(f'{path}-wal'),Path(f'{path}-shm')):
                assert candidate.exists()
                assert candidate.stat().st_mode & 0o777 == 0o600
        finally:
            db.close()
    finally:
        os.umask(previous_umask)


def test_capture_without_phone_legacy_queue_unchanged_and_edit_ttl(tmp_path):
    m=collector();db=m.database(tmp_path/'source.sqlite3')
    published=m.utcnow()
    assert m.capture_for_app(db,'public_channel',12345,88,'Нужна машина\nАлматы → Москва',published)
    assert not m.capture_for_app(db,'public_channel',12345,88,'Нужна машина\nАлматы → Москва',published)
    assert m.capture_for_app(db,'public_channel',12345,88,'Нужна машина\nАлматы → Москва\nЦена 100 USD',published)
    assert db.execute('select count(*) from app_messages').fetchone()[0]==1
    assert db.execute('select count(*) from queue').fetchone()[0]==0
    assert db.execute('select source_date from app_messages').fetchone()[0]==published.timestamp()


def test_app_capture_keeps_publications_through_fifteen_day_window(tmp_path):
    m=collector();db=m.database(tmp_path/'source.sqlite3')
    recent=m.utcnow()-timedelta(days=14,hours=23)
    stale=m.utcnow()-timedelta(days=15,hours=1)
    assert m.capture_for_app(db,'public_channel',12345,88,'Тент',recent)
    assert not m.capture_for_app(db,'public_channel',12345,89,'Тент',stale)
    assert db.execute('select count(*) from app_messages').fetchone()[0]==1


def test_initial_telegram_publication_is_strictly_under_twenty_four_hours():
    m=collector();now=m.utcnow()
    valid='Алматы → Москва\nГруз: шины\n+77000000004'
    assert m.eligible(valid,now-timedelta(hours=23,minutes=59),now=now)
    assert not m.eligible(valid,now-timedelta(hours=24),now=now)
    assert not m.eligible(valid,now-timedelta(hours=30),now=now)


def test_collector_payload_retention_is_bounded_and_preserves_cursors(tmp_path):
    m=collector();db=m.database(tmp_path/'source.sqlite3')
    now=datetime(2026, 10, 31, tzinfo=timezone.utc).timestamp()
    stale=now-19*24*3600
    recent=now-16*24*3600
    with db:
        for ident,source_message,source_date in ((1,101,stale),(2,102,stale),(3,103,recent)):
            db.execute('''INSERT INTO app_messages
                (id,source,source_id,source_message,source_date,text,phones,revision,received_at,updated_at)
                VALUES(?,?,?,?,?,?,?,?,?,?)''',
                (ident,'public_channel',12345,source_message,source_date,'raw body','[]','revision',now,now))
            db.execute('''INSERT INTO app_message_metadata
                (source_id,source_message,has_media,media_type,entity_contacts,source_date,updated_at)
                VALUES(?,?,?,?,?,?,?)''',
                ('12345',source_message,0,None,'[]',source_date,now))
        db.execute("INSERT INTO app_cursors(source,message_id) VALUES('public_channel',900)")
        db.execute("INSERT INTO app_history(source,oldest_id,started_at,checked_at,completed_at) VALUES('public_channel',1,1,2,3)")

    assert m.purge_expired_app_payloads(db, now=now, batch_size=1)==1
    assert db.execute('SELECT count(*) FROM app_messages').fetchone()[0]==2
    assert db.execute('SELECT count(*) FROM app_message_metadata').fetchone()[0]==2
    assert db.execute('SELECT message_id FROM app_cursors WHERE source=?',('public_channel',)).fetchone()[0]==900
    assert db.execute('SELECT completed_at FROM app_history WHERE source=?',('public_channel',)).fetchone()[0]==3
    assert m.purge_expired_app_payloads(db, now=now, batch_size=500)==1
    assert db.execute('SELECT source_message FROM app_messages').fetchone()[0]==103
    assert db.execute('SELECT source_message FROM app_message_metadata').fetchone()[0]==103


def test_incoming_delivers_before_telegram_and_survives_restart(tmp_path,monkeypatch):
    monkeypatch.setenv('EXTERNAL_FREIGHT_IMPORT_ENABLED','true')
    m=collector();path=tmp_path/'source.sqlite3';db=m.database(path)
    m.capture_for_app(db,'public_channel',12345,88,'Есть свободная машина\nАлматы → Москва\n+77000000003',m.utcnow())
    received=[]
    def opener(request,timeout):
        records=json.loads(request.data)['records'];received.extend(records)
        class Response:
            status=200
            def __enter__(self):return self
            def __exit__(self,*args):pass
            def read(self):return json.dumps({'results':[{'id':str(i),'result':'created'} for i,_ in enumerate(records)]}).encode()
        return Response()
    adapter=ExternalFreightFeedAdapter(db_path=str(tmp_path/'adapter.sqlite3'),api_url='https://qa2.urtruck.kz',importer_key='test',opener=opener)
    worker=IncomingQueueBridge(path,adapter)
    good=adapter.opener
    adapter.opener=lambda *a,**kw: (_ for _ in ()).throw(OSError('offline'))
    assert worker.run_once()['status']=='retry_scheduled'
    assert adapter.pending_count()==1
    adapter.opener=good
    adapter.clock=lambda:datetime.now(timezone.utc).timestamp()+60
    result=IncomingQueueBridge(path,adapter).run_once()
    assert result['sent']==1 and result['scanned']==0
    assert received[0]['kind']=='vehicle' and received[0]['status']=='active'
    assert IncomingQueueBridge(path,adapter).run_once()['sent']==0
    assert db.execute('select count(*) from queue').fetchone()[0]==0


def test_incoming_clear_kind_with_missing_contact_is_published_without_fabrication(tmp_path,monkeypatch):
    monkeypatch.setenv('EXTERNAL_FREIGHT_IMPORT_ENABLED','true')
    m=collector();path=tmp_path/'source.sqlite3';db=m.database(path)
    m.capture_for_app(db,'public_channel',12345,89,'Груз готов\nХоргос → Алматы',m.utcnow())
    received=[]
    def opener(request,timeout):
        records=json.loads(request.data)['records'];received.extend(records)
        class Response:
            status=200
            def __enter__(self):return self
            def __exit__(self,*args):pass
            def read(self):return json.dumps({'results':[{'id':str(i),'result':'created'} for i,_ in enumerate(records)]}).encode()
        return Response()
    adapter=ExternalFreightFeedAdapter(db_path=str(tmp_path/'adapter.sqlite3'),api_url='https://qa2.urtruck.kz',importer_key='test',opener=opener)
    result=IncomingQueueBridge(path,adapter).run_once()
    assert result['sent']==1 and result['review']==0
    assert received[0]['status']=='active' and received[0]['contacts']==[]
    with adapter._connect() as state:
        reason=state.execute('SELECT reason FROM incoming_bridge_seen').fetchone()[0]
    assert reason=='accepted'
    assert db.execute('SELECT count(*) FROM queue').fetchone()[0]==0


def test_publisher_has_no_night_gate():
    m=collector()
    class DB:
        def execute(self,query,*args):
            class R:
                def fetchone(self):return [None] if 'max(' in query else [0]
            return R()
    assert m.due(DB(),datetime(2026,10,24,22,0,tzinfo=timezone.utc))


def test_one_closed_block_does_not_close_other_blocks():
    a,b=map_selected_messages(raw('1. Алматы → Москва\nГруз: доски\nЗаявка закрыта\n2. Астана → Бишкек\nЕсть свободная машина'))
    assert a['status']=='closed' and b['status']=='active'


def test_empty_container_and_vehicle_wording_do_not_mix():
    item=map_selected_message(raw('Алматы → Павлодар\nГруз: порожние контейнеры\nНужна машина'))
    assert item['kind']=='cargo' and item['status']=='active'


def test_both_feeds_accept_new_posts_and_repeat_delivery_of_same_post_is_idempotent(tmp_path,monkeypatch):
    monkeypatch.setenv('EXTERNAL_FREIGHT_IMPORT_ENABLED','true')
    m=collector();path=tmp_path/'source.sqlite3';db=m.database(path)
    texts=['Алматы → Москва\nГруз: шины\n+77000000004','Астана → Бишкек\nЕсть свободная машина\n+77000000005']
    for i,text in enumerate(texts):m.capture_for_app(db,'public_channel',12345,88+i,text,m.utcnow())
    # Новый пост того же автора с тем же текстом — отдельная публикация.
    m.capture_for_app(db,'public_channel',12345,90,texts[0],m.utcnow())
    received=[]
    def opener(request,timeout):
        records=json.loads(request.data)['records'];received.extend(records)
        class Response:
            status=200
            def __enter__(self):return self
            def __exit__(self,*args):pass
            def read(self):return json.dumps({'results':[{'id':str(i),'result':'created'} for i,_ in enumerate(records)]}).encode()
        return Response()
    adapter=ExternalFreightFeedAdapter(db_path=str(tmp_path/'adapter.sqlite3'),api_url='https://qa2.urtruck.kz',importer_key='test',opener=opener)
    result=IncomingQueueBridge(path,adapter).run_once()
    assert result['sent']==3 and result['duplicates']==0
    assert {r['kind'] for r in received}=={'cargo','vehicle'}
    assert len({(r['source_id'],r['source_message_id']) for r in received})==3
    assert IncomingQueueBridge(path,adapter).run_once()['sent']==0


def test_telegram_queue_keeps_new_post_by_same_author_and_deduplicates_same_post(tmp_path):
    m=collector();db=m.database(tmp_path/'telegram-identity.sqlite3');now=m.utcnow()
    text='Алматы → Москва\nГруз: шины\n+77000000004'
    assert m.enqueue(db,'public_channel',12345,88,text,now)
    assert m.enqueue(db,'public_channel',12345,90,text,now)
    assert not m.enqueue(db,'public_channel',12345,90,text,now)
    assert db.execute('SELECT count(*) FROM queue').fetchone()[0]==2
    db.close()


def test_scan_failure_keeps_first_durable_cursor_and_recovers_next_message(tmp_path,monkeypatch):
    import asyncio
    import sys
    import types
    m=collector();m.ROOT=tmp_path;m.SOURCES=('test_channel',)
    class FloodWaitError(Exception):pass
    monkeypatch.setitem(sys.modules,'telethon.errors',types.SimpleNamespace(FloodWaitError=FloodWaitError))
    db=m.database(tmp_path/'source.sqlite3')
    class Reader:
        fail=True
        queries=[]
        async def get_entity(self,source):return types.SimpleNamespace(id=12345,noforwards=False)
        async def iter_messages(self,entity,**kwargs):
            self.queries.append(kwargs)
            if not kwargs.get('reverse'):return  # Exercise failure in checkpointed history.
            for i in [1,2]:
                if i<=kwargs.get('min_id',0):continue
                if i==2 and self.fail:raise OSError('temporary')
                yield types.SimpleNamespace(id=i,date=m.utcnow(),raw_text='Алматы → Москва\nГруз: шины',noforwards=False)
    reader=Reader()
    asyncio.run(m.collect(reader,db))
    assert db.execute('select message_id from app_cursors').fetchone()[0]==1
    assert db.execute('select count(*) from app_messages').fetchone()[0]==1
    reader.fail=False
    asyncio.run(m.collect(reader,db))
    forward_queries=[query for query in reader.queries if query.get('reverse')]
    assert forward_queries[-1]['reverse'] is True and forward_queries[-1]['min_id']==1
    assert reader.queries[-1]=={'limit':m.APP_HISTORY_PAGE}
    assert db.execute('select message_id from app_cursors').fetchone()[0]==2
    assert db.execute('select count(*) from app_messages').fetchone()[0]==2



def test_wide_channel_gate_requires_route_and_phone_only(tmp_path):
    m=collector();m.ROOT=tmp_path
    now=m.utcnow()
    long_post='Алматы → Москва\n+77001234567\n' + ('Подробности без обязательной цены. ' * 180)
    assert m.DESTINATION_NAME == '@UrTruck_UT'
    assert m.eligible(long_post, now)
    assert not m.eligible('Есть тент\n+77001234567', now)
    assert not m.eligible('Алматы → Москва\nбез телефона', now)


def test_all_seventeen_sources_are_enabled_for_both_outputs(tmp_path):
    m=collector()
    assert len(m.app_sources())==17
    m.ROOT=tmp_path;m.SOURCES=('base_channel', 'second_channel')
    (tmp_path/'app-sources.json').write_text(json.dumps(['extra_channel', 'second_channel']))
    assert m.app_sources()==('base_channel','second_channel','extra_channel')
    db=m.database(tmp_path/'source.sqlite3')
    status=m.status(db)
    assert status['sources']==['base_channel','second_channel','extra_channel']


def test_near_duplicate_is_not_discarded_by_similarity_threshold():
    m=collector()
    a='Алматы → Москва\nГруз: шины\n+77001234567'
    b='Алматы → Москва\nНужна машина для перевозки шин\n+77001234567'
    assert not m.similar(a,b)
    assert m.similar(a,'Алматы → Москва\nГруз: шины\n+7 700 123 45 67')


def test_destination_change_archives_group_state_and_requeues_only_fresh(tmp_path):
    m=collector();path=tmp_path/'source.sqlite3';db=m.database(path)
    now=m.utcnow().timestamp()
    with db:
        db.execute('INSERT INTO prior VALUES(?,?,?)',(17,'Алматы → Москва\n+77001234567','2026-10-24'))
        db.execute("INSERT INTO queue(source,source_id,source_message,source_date,text,phones,fingerprint,status,published_date,published_at) VALUES(?,?,?,?,?,?,?,?,?,?)",('public_channel',123,1,now,'Алматы → Москва\n+77001234567','[]','old-fingerprint','published','2026-10-24',now))
        db.execute("INSERT INTO queue(source,source_id,source_message,source_date,text,phones,fingerprint,status,published_date,published_at) VALUES(?,?,?,?,?,?,?,?,?,?)",('public_channel',123,2,now-25*60*60,'Астана → Бишкек\n+77001234567','[]','stale-fingerprint','published','2026-10-23',now-25*60*60))
        db.execute("DELETE FROM metadata WHERE key IN ('destination_name','destination_started_at')")
    db.close()
    migrated=m.database(path)
    assert migrated.execute('SELECT count(*) FROM prior').fetchone()[0]==0
    assert migrated.execute('SELECT count(*) FROM prior_group_archive_20261025').fetchone()[0]==1
    row=migrated.execute('SELECT status,published_at FROM queue').fetchone()
    assert tuple(row)==('queued',None)
    assert migrated.execute('SELECT count(*) FROM queue_group_archive_20261025').fetchone()[0]==2
    assert migrated.execute('SELECT status FROM queue WHERE source_message=2').fetchone()[0]=='published'
    assert migrated.execute("SELECT value FROM metadata WHERE key='destination_name'").fetchone()[0]=='@UrTruck_UT'
    channel_status=m.status(migrated)
    assert channel_status['queue']=={'queued':1}
    assert channel_status['published_today']==0
