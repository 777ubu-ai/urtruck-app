"""Публичные ссылки зеркала не меняют идентификаторы и закладки."""
import os
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

from database import external_freight_dal as dal
from database.external_freight_connection import get_conn


class PublicMirrorLinksTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.env = patch.dict(os.environ, {"EXTERNAL_FREIGHT_DB_PATH": self.temp.name + "/feed.sqlite3"})
        self.env.start()
        dal.init_schema()
        now = datetime.now(timezone.utc)
        with get_conn() as db:
            for number in range(3):
                db.execute(
                    "INSERT INTO external_freight_items "
                    "(id,kind,source_id,source_message_id,source_published_at,ingested_at,updated_at,"
                    "expires_at,original_text,source_revision,status,origin_source) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
                    (f"item-{number}", "cargo", "mirror", str(number + 1), now.isoformat(),
                     now.isoformat(), now.isoformat(), (now + timedelta(days=1)).isoformat(),
                     "Публичное объявление", "v1", "active", "oldchannel"),
                )
            db.execute("INSERT INTO external_freight_bookmarks(owner_id,item_id,saved_at) VALUES(?,?,?)",
                       ("owner", "item-0", now.isoformat()))

    def tearDown(self):
        self.env.stop()
        self.temp.cleanup()

    def test_legacy_without_mirror_table(self):
        item = dal.get_item("item-0", "owner")
        self.assertEqual((item["origin_source"], item["source_message_id"]), ("oldchannel", "1"))

    def test_public_links_in_list_and_detail_keep_identity_and_bookmark(self):
        with get_conn() as db:
            db.execute("CREATE TABLE urtruck_public_mirror_map_v1 "
                       "(prod_id TEXT PRIMARY KEY, test_id TEXT NOT NULL UNIQUE, last_hash TEXT NOT NULL)")
            db.executemany("INSERT INTO urtruck_public_mirror_map_v1 VALUES(?,?,?)",
                           [(f"prod-{n}", f"item-{n}", "hash") for n in range(3)])
            db.execute("CREATE TABLE urtruck_public_mirror_links_v1 "
                       "(test_id TEXT PRIMARY KEY, origin_source TEXT, source_message_id TEXT)")
            db.executemany("INSERT INTO urtruck_public_mirror_links_v1 VALUES(?,?,?)",
                           [("item-0", "@publicchannel", "123"), ("item-1", "bad/link", "456"),
                            ("item-2", "publicchannel", "https://example.org")])
        first = dal.list_items(kind="cargo", owner_id="owner", limit=2, include_total=True)
        second = dal.list_items(kind="cargo", owner_id="owner", limit=2, cursor=first["next_cursor"])
        items = {x["id"]: x for x in first["items"] + second["items"]}
        self.assertEqual(first["total"], 3)
        self.assertEqual(len(items), 3)
        self.assertTrue(items["item-0"]["saved"])
        self.assertEqual((items["item-0"]["origin_source"], items["item-0"]["source_message_id"]),
                         ("publicchannel", "123"))
        self.assertEqual(dal.get_item("item-0", "owner")["source_message_id"], "123")
        self.assertIsNone(items["item-1"]["origin_source"])
        self.assertIsNone(items["item-2"]["origin_source"])
        self.assertEqual(items["item-2"]["source_message_id"], "3")
        with get_conn() as db:
            row = db.execute("SELECT origin_source,source_message_id FROM external_freight_items WHERE id='item-0'").fetchone()
            self.assertEqual(tuple(row), ("oldchannel", "1"))
            self.assertEqual(db.execute("SELECT count(*) FROM external_freight_bookmarks").fetchone()[0], 1)


if __name__ == "__main__":
    unittest.main()
