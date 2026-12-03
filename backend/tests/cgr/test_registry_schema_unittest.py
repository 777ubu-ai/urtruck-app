"""Synthetic page checks: login pages are not empty public registries."""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from cgr.exceptions import CGRParseError
from cgr.parsers import parse_public_list, normalize_status


class RegistrySchemaTest(unittest.TestCase):
    def test_unrelated_login_table_is_rejected(self):
        with self.assertRaises(CGRParseError):
            parse_public_list('<html><table><tr><th>Вход</th></tr><tr><td>Пароль</td></tr></table></html>')

    def test_empty_registry_with_expected_header_is_accepted(self):
        self.assertEqual(parse_public_list('<table><tr><th>КПП</th><th>ГРНЗ</th><th>Дата</th><th>Статус</th></tr></table>'), [])

    def test_distinct_registry_statuses_are_not_collapsed(self):
        self.assertEqual(normalize_status('Въехал на пункт пропуска')['code'], 'entered')
        self.assertEqual(normalize_status('Пропуск аннулирован')['code'], 'annulled')
        self.assertEqual(normalize_status('Пропуск просрочен')['code'], 'overdue')
        self.assertEqual(normalize_status('Пропуск отозван')['code'], 'revoked')

    def test_recorded_registry_header_is_recognized(self):
        html = (Path(__file__).parent / 'fixtures' / 'public_list_p1.html').read_text(encoding='utf-8')
        self.assertGreater(len(parse_public_list(html)), 0)


if __name__ == '__main__':
    unittest.main()
