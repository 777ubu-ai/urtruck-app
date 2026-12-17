# UR-NAV-006 — доказательства исходного кандидата

Исходный SHA 7bcb0b660e1c10199ff3417897a3d6a023f2ece8.
Удалённая база ee15538d99761f95e556ec9f693a54012e90026e.
Исходный кандидат сохранён в ur-nav-006-7bcb0b6.bundle.
SHA-256 bundle 8b4e905acca9dfec78b3d3b728405eb9cb9bc27b3d2301ce0458dbfc9a6fa9d1.

## Проверки 7bcb0b6

Lint прошёл, 704 активных JS-файла. Адресный тест счётчиков прошёл 22/22.
Восемь проверок цветов до исправления падали, после исправления проходят.
Тест использует синтетические данные, реальные счётчики и устройства не измерены.

Проверки цветов и жизненного цикла счётчика
~~~
✔ driver: home count has a defined color in light, ceramic=false (5.213208ms)
✔ driver: home count has a defined color in light, ceramic=true (0.791458ms)
✔ driver: home count has a defined color in dark, ceramic=false (0.702125ms)
✔ driver: home count has a defined color in dark, ceramic=true (0.736708ms)
✔ client: home count has a defined color in light, ceramic=false (0.674167ms)
✔ client: home count has a defined color in light, ceramic=true (0.601625ms)
✔ client: home count has a defined color in dark, ceramic=false (0.653625ms)
✔ client: home count has a defined color in dark, ceramic=true (0.963708ms)
✔ driver: visible loading, bounded automatic recovery without navigating (1.863167ms)
✔ client: visible loading, bounded automatic recovery without navigating (1.819333ms)
✔ remount and network failure preserve last successful count; new response replaces it (1.216458ms)
✔ prolonged failures retry at most once per minute and stop in background (1.692833ms)
✔ blur and unmount cancel pending retries (0.987875ms)
✔ timeout recovers automatically, late cancelled response cannot overwrite newer value (1.663292ms)
✔ account change hides old count and discards outstanding response (2.145333ms)
✔ 401: clears cached count without retry loop (1.625625ms)
✔ 403: clears cached count without retry loop (0.85625ms)
✔ old count remains visible with a clock marker during refresh (0.776916ms)
✔ restart restores saved count before the API completes and respects account scope (1.361875ms)
✔ server stale snapshot retains its number and shows the clock marker (0.618375ms)
✔ driver: recovers from a prolonged outage without opening the feed (1.544791ms)
✔ client: recovers from a prolonged outage without opening the feed (1.141625ms)
ℹ tests 22
ℹ pass 22
ℹ fail 0
ℹ skipped 0
~~~

Typecheck в прежнем режиме strict false дал 1357 диагностик на ee15538 и 1355 на 7bcb0b6. Новых по файлу, коду и сообщению нет. Код выхода обеих проверок 2.
Дополнительный строгий режим дал 5873 и 5884, 31 новая и 20 исчезнувших диагностик. Он остаётся непроходящим.

Предыдущие 1879 дополнительных тестов и 225 адресных проверок относились к 937805d. Они не являются полным CI 7bcb0b6.
На 937805d локальные iOS Simulator, Android AVD и web сборки прошли. Физические устройства и живой API этим не подтверждены.

## SHA-256 исходных журналов
~~~
count-color-tests-final.log  11998a52e261c31c2dab3459909f5ad98d9e1bbeabdc7a9da3907e4a9716816c
lint-fixed.log  d35b277c37ed0b356c784c9a6fb180b0894b6166debec80a8811c612687cee67
typecheck-fixed-delta.json  aadb570125be8ca52a42d27e67ab5a0a7bff478deb952e72370cf335f79bc4dc
typecheck-fixed.log  ad4a6ca7415c91db533282fafd0463b54aa7ee8f84342d8ded31498242d87a99
unit-additional.log  eee27c3db5524816aede71a3701291171c38c2ee5e02c68aa2bc9e390564766c
targeted-tests.log  76f82bd31c1158d1c9a28458fdf457129353223e7d2089f2d3500064e5c72828
~~~
