#!/usr/bin/env python3
"""Проверить значения Expo и адрес API непосредственно в готовом APK."""
import argparse
import json
import re
import zipfile


def verify(apk, source_sha, api_url):
    if not re.fullmatch(r'[0-9a-f]{40}', source_sha):
        raise ValueError('Некорректный полный SHA исходников')
    if api_url != 'https://qa2.urtruck.kz':
        raise ValueError('Нужен адрес изолированной тестовой среды')
    with zipfile.ZipFile(apk) as archive:
        if archive.namelist().count('assets/app.config') != 1:
            raise ValueError('В APK должен быть один assets/app.config')
        if archive.namelist().count('assets/index.android.bundle') != 1:
            raise ValueError('В APK должен быть один JavaScript-бандл')
        config = json.loads(archive.read('assets/app.config'))
        extra = config.get('extra', {})
        if not isinstance(extra, dict) or extra.get('urtruckSourceSha') != source_sha:
            raise ValueError('SHA в assets/app.config не совпадает с исходниками')
        print('Проверка SHA в assets/app.config: PASS', flush=True)
        if extra.get('urtruckApiUrl') != api_url or extra.get('urtruckBuildFlavor') != 'qa2':
            raise ValueError('API или профиль в assets/app.config не совпадает с тестовой средой')
        if extra.get('urtruckExternalFreightEnabled') is not True:
            raise ValueError('В конфигурации APK не включена внешняя лента тестовой среды')
        if api_url.encode('utf-8') not in archive.read('assets/index.android.bundle'):
            raise ValueError('Адрес тестового API отсутствует в JavaScript-бандле')
        print('Проверка тестового API в конфигурации и бандле: PASS', flush=True)
        print('Внешняя лента включена в конфигурации APK: PASS', flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--apk', required=True)
    parser.add_argument('--source-sha', required=True)
    parser.add_argument('--api-url', required=True)
    args = parser.parse_args()
    verify(args.apk, args.source_sha, args.api_url)
