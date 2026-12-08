import json
import tempfile
import unittest
import zipfile
from pathlib import Path
from scripts.verify_android_embedded_config import verify

SHA = 'a' * 40
API = 'https://qa2.urtruck.kz'


class VerifyAndroidConfig(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.apk = Path(self.temp.name) / 'test.apk'

    def make_apk(self, sha=SHA, url=API, flavor='qa2', bundle=API, external_feed=True):
        extra = {'urtruckSourceSha': sha, 'urtruckApiUrl': url, 'urtruckBuildFlavor': flavor}
        if external_feed is not None:
            extra['urtruckExternalFreightEnabled'] = external_feed
        config = {'extra': extra}
        with zipfile.ZipFile(self.apk, 'w') as archive:
            archive.writestr('assets/app.config', json.dumps(config))
            archive.writestr('assets/index.android.bundle', bundle)

    def test_accepts_config_not_present_in_javascript_bundle(self):
        self.make_apk()
        verify(self.apk, SHA, API)

    def test_rejects_missing_or_disabled_external_feed(self):
        for value in (None, False, 'true'):
            with self.subTest(value=value):
                self.make_apk(external_feed=value)
                with self.assertRaisesRegex(ValueError, 'внешняя лента'):
                    verify(self.apk, SHA, API)

    def test_rejects_wrong_sha(self):
        self.make_apk(sha='b' * 40)
        with self.assertRaisesRegex(ValueError, 'SHA'):
            verify(self.apk, SHA, API)

    def test_rejects_production_or_missing_bundle_url(self):
        for values in ({'url': 'https://urtruck.kz'}, {'flavor': 'production'}, {'bundle': 'no-url'}):
            with self.subTest(values=values):
                self.make_apk(**values)
                with self.assertRaises(ValueError):
                    verify(self.apk, SHA, API)


if __name__ == '__main__':
    unittest.main()
