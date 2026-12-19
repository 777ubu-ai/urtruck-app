# Мои финансы V2 — отчёт приёмки 20.12.2026

## PRE-FLIGHT

- **Branch/SHA:** `feat/finance-workspace-v2-pr-20261219`; исходный HEAD `da031952583071609fed4fd271d852eb7ae700a9`. Работа продолжена в существующем worktree. Код и тесты остаются незакоммиченными; индекс не менялся. `node_modules` — внешний симлинк на `/private/tmp/urtruck-expenses-web-preview-20261219/node_modules`, не менялся и не включён в дифф.
- **Base/PR:** база PR810 `725f50ef5e33a8f70c30be32a39a70ca9e40a195`; PR809 `348de297af62c870c631fb361ea4d982ec8ade7b` сохранён в истории. Production SHA: UNKNOWN. Защищённый релиз не затрагивался.
- **Known-good:** координатор сообщил о Web E2E `1 passed (5.1s)` и семи PNG для текущего этапа; ранее подтверждённые файлы находятся в `/private/tmp/urtruck-finance-v2-final3-owner-web-evidence`. Перезапуск не выполнялся: исходники приложения после указанной проверки не менялись, последующие изменения затронули только acceptance-тесты/отчёт. E2E использует synthetic fixtures, не QA2/production и не подтверждает native UI.
- **Scope:** `backend/api/expense_workspace.py`, finance screen/API/copy, целевые backend/frontend тесты, E2E сценарий и finance журнал. SQLite-схема применяется только additive `CREATE/ALTER/INDEX` и backfill. **Protected:** аутентификация/роль UrTruck, публичные ленты, объявления, рейсы и машины, сделки/FSM, чат, GPS/карты, документы чата, push, QA2, production, магазины.
- **Checks:** целевые backend API+legacy regressions, frontend/profile harness, lint, py_compile, diff check; нагрузочные прогоны только на временной SQLite fixture. Web E2E не повторять без изменения исходников. Native runner и локальные порты не обходить.
- **Rollback:** откатить только кодовый дифф относительно `da031952583071609fed4fd271d852eb7ae700a9`. Не удалять добавленные таблицы/поля, чеки, обязательства, привязки или новые финансовые записи. При применённой схеме оставить её на месте; любые преобразования/свёртка — отдельная миграция после backup только изолированной БД.

## Сверка исходного ТЗ и диффа

В репозитории отдельного документа первоначального ТЗ с иным именем не найдено. Полный доступный scope сверен по `FINANCE_WORKSPACE_V2_FINISH_TZ.md`, acceptance от 20.12 и предыдущему журналу `FINANCE_WORKSPACE_V2_PR.md`.

| Область | Статус | Доказательство / пробел |
|---|---|---|
| Денежные движения, расход/доход/платёж, валюты, minor units, idempotency, версии, soft-delete | PASS для целевого API | CRUD, повторная отправка, конфликт версии и исправление итогов покрыты backend tests; суммы хранятся в minor units. |
| Расчёт денег и обязательств | PASS для проверенных примеров | 5000/3000/1500 → net 1500, остаток 2000; одновременно incoming 6000/4000 и outgoing 4800/3000 → остатки 2000/1800; 110 при обязательстве 100 → остаток 0, переплата 10. Проверены разные валюты и период против остатка as-of даты. |
| Несколько контрагентов, точная связь платежа/расхода, повторная оплата | PASS для целевого API | Несколько обязательств требуют однозначного `obligation_id`; оплачивающий расход не создаёт вторую проводку. |
| Разделение ролей приложения и finance mode | PASS на API fixture | Книги `driver/client/forwarder` разделены; platform role не меняется. |
| Приватность / IDOR / receipts | PASS на тестовых API routes | Чужой владелец не получает контексты, движения и receipt; проверены owner/role/mode, приватный рейс и `Cache-Control: no-store, private`. Реальные пользователи/БД не использовались. |
| Legacy migration | PASS для тестовой копии схемы | Повторный init сохраняет старую строку обязательства/ID и связывает исторический платёж; destructive `DROP` отсутствует. Точная миграция на production/QA данных не запускалась. |
| Пагинация и stale response | PASS локально | Ограниченные страницы журнала, фильтры и отсутствие stale обновления покрыты API/frontend тестами. |
| Нагрузка | PASS локальный замер, не SLA | См. таблицу ниже: 9 замеров на каждой изолированной выборке. Сеть, дисковая нагрузка сервера и мобильный UI не включены. |
| 9 языков | PASS для строковых ключей | Finance harness проверяет наличие подписей во всех девяти языках. Узкие native экраны и полнота смыслового перевода не проверены визуально. |
| Web визуальная приёмка | PARTIAL | Координатор: 1/1 E2E, 5.1 s, 7 PNG на synthetic fixtures; этот E2E не повторялся. Здесь PNG не просмотрены повторно, и они не доказывают новую native клавиатуру/safe area. |
| iOS / Android, камера, клавиатура, safe area, offline/перезапуск | BLOCKED | Вызовы CoreSimulatorService не проходят в sandbox (`Connection refused`/нет доступного runtime); adb daemon не может открыть `tcp:5037` (`Operation not permitted`). Сборка также не безопасна из текущего `app.json`/`eas.json`: package/bundle ID `com.urtruck.app`, а EAS development/preview API задан как `https://urtruck.kz`. Не запускать эти профили на пользовательском устройстве. |
| Данные/счётчики marketplace и полная регрессия ролей | BLOCKED / не измерено | Для внешних грузов, внешних машин и собственных объявлений видимый счётчик и авторизованный API в одинаковых production/QA условиях не измерялись. QA2/production запрещены scope; числа не угадывались. Остальные marketplace/chat/GPS/push регрессии не запускались, finance-only тесты их не подтверждают. |
| Обязательства — удаление | PARTIAL | API предоставляет создание/обновление, но удаление обязательства не обнаружено. В исходном ТЗ явно сформулирован CRUD платежей; удаление обязательства требует продуктового правила о сохранении связанных платежей и не добавлялось без него. |

## Проверки и команды

- PASS — `/private/tmp/urtruck-profile-switch-venv/bin/python -m pytest -q -s backend/tests/test_expense_workspace.py backend/tests/test_driver_expenses.py backend/tests/test_driver_expenses_regressions.py backend/tests/test_finance_v2_acceptance.py`: **75 passed**, 3 сторонних deprecation warnings. Изолированные тесты также печатают `market-expiry opportunistic cleanup failed: no such column: c.published_at` из общего cleanup hook fixture; проверка финансовых assertions прошла.
- PASS — `node --experimental-loader ./tests/frontend/loader.mjs --test tests/frontend/test_expense_workspace.mjs tests/frontend/test_profile_expenses_card.mjs`: **11/11 passed**. Node печатает предупреждения о deprecated loader и typeless module.
- PASS — `npm run lint`: `[lint] PASS: parsed 702 active JavaScript files`.
- PASS — `/private/tmp/urtruck-profile-switch-venv/bin/python -m py_compile backend/api/expense_workspace.py backend/tests/test_finance_v2_acceptance.py`.
- PASS — `git diff --check`.
- FAIL — `npm run test:unit`: **2100 passed, 1 failed**. Failure `tests/frontend/test_external_freight_scope.mjs:48` expects the committed `src/screens/ProfileScreen.js` SHA `c2dcb17e…`, but current committed file SHA is `213be4bb…`. `ProfileScreen.js` is not changed in this working diff; failure is a stale repository digest assertion, not caused by this finance patch. It remains a suite failure and needs its own baseline/test update before a clean full-suite PASS.
- NOT RUN — новый Web E2E: координатор уже подтвердил 1/1 (5.1 s), а исходники приложения после этого подтверждения не менялись. Повтор запускать только при последующем изменении app-кода.
- BLOCKED — `xcrun simctl list devices available`: CoreSimulatorService недоступен/`Connection refused`, доступный runtime не обнаружен. `adb devices -l`: ADB daemon не стартует, не может открыть smartsocket `tcp:5037` из-за `Operation not permitted`. Ограничение не обходилось.

### Изолированная нагрузка: локальный FastAPI TestClient + временная SQLite

Каждая строка ниже — 9 последовательных измерений на размере, p50 — медиана, p95 — nearest-rank. Первая страница расходов и общего журнала ограничена 50 строками; пересечение первых двух страниц проверено.

| Записей | Summary p50 / p95 ms | Expense page p50 / p95 ms | Journal page p50 / p95 ms |
|---:|---:|---:|---:|
| 100 | 2.2 / 2.4 | 3.8 / 4.2 | 4.2 / 4.3 |
| 1,000 | 3.4 / 4.2 | 3.9 / 4.7 | 4.9 / 6.3 |
| 10,000 | 15.8 / 23.7 | 3.8 / 4.2 | 11.8 / 18.2 |

## Безопасный план мобильной приёмки для координатора

Пока не запускать `eas build --profile development/preview`, `expo run:*` или установку: профили сейчас указывают production API и идентификатор приложения владельца. Координатору на разрешённом Mac runner:

1. Использовать этот же исходный checkout/SHA и создать **временную копию сборки вне git/worktree** (без `.git`, без копирования/изменения общего `node_modules`); там временно задать отдельные `ios.bundleIdentifier` и `android.package` (например `com.urtruck.finance.qa`), отдельное display name, и `EXPO_PUBLIC_API_URL` на изолированный fixture backend. Убедиться, что авторизация, API и файлы чеков работают только с synthetic fixture, backend пишет только в отдельную SQLite БД/каталог файлов, внешние requests отключены. Не использовать аккаунт или сессию владельца. Сохранить diff конфигурационного overlay и SHA исходного дерева.
2. Убедиться через `npx expo config --json` в копии, что iOS/Android ID — `.finance.qa`, API — изолированный host; если любой пункт не совпадает, остановить приёмку.
3. На разрешённом runner определить `ART=/private/tmp/finance-v2-native-<CANDIDATE_SHA>` и создать каталоги `mkdir -p "$ART/ios" "$ART/android"`. В копии подтвердить config JSON, отдельные IDs и изолированный API; только после этого на симуляторе выполнить `EXPO_PUBLIC_API_URL=http://127.0.0.1:<FIXTURE_PORT> npx expo run:ios --device '<iOS Simulator name>' 2>&1 | tee "$ART/ios-build.log"`. На Android emulator использовать адрес fixture API, доступный emulator (`10.0.2.2:<FIXTURE_PORT>`), затем `EXPO_PUBLIC_API_URL=http://10.0.2.2:<FIXTURE_PORT> npx expo run:android --device <EMULATOR_SERIAL> 2>&1 | tee "$ART/android-build.log"`. Не использовать профиль EAS с зафиксированным `https://urtruck.kz`.
4. До запуска: `npx expo config --json > "$ART/expo-config.json"`; `git rev-parse HEAD > "$ART/source-sha.txt"`; `git diff --binary > "$ART/source.patch"`. Для скриншотов каждой формы/состояния после ручного перехода: iOS `xcrun simctl io "$IOS_UDID" screenshot "$ART/ios/01-home.png"` (следующие имена: `02-diary.png`, `03-expense-form.png`, `04-income-form.png`, `05-payment-form.png`, `06-private-trip.png`, `07-keyboard.png`, `08-error-retry.png`, `09-empty.png`, `10-reports.png`); Android `adb -s "$ANDROID_SERIAL" exec-out screencap -p > "$ART/android/01-home.png"` с такими же именами. Для Android сохранить `adb -s "$ANDROID_SERIAL" shell pm path com.urtruck.finance.qa` и `shasum -a 256 android/app/build/outputs/apk/debug/app-debug.apk`; для iOS упаковать `.app` командой `ditto -c -k --sequesterRsrc --keepParent "$IOS_APP" "$ART/ios/UrTruck-finance-qa.app.zip"`, затем `shasum -a 256 "$ART/ios/UrTruck-finance-qa.app.zip"`. Также записать ID, версия/номер, endpoint fixture server и его DB/file path. Проверить на каждой платформе все 9 языков, формы расхода/дохода/платежа/рейса, настоящую клавиатуру, safe area, фото-чек, back, offline/retry и перезапуск; Android дополнительно keyboard resize/back. Включить screenshots главного экрана, каждой формы, клавиатуры, ошибки/retry, пустого состояния и отчётов.
5. Для каждого тестового сценария записать роль приложения, finance mode, фильтры, fixture seed/счётчики ответов, время и источник. Внешние грузы, внешние машины и собственные объявления сверять отдельно только при доступном согласованном QA окружении; иначе фиксировать `не измерено`.

**Точный шаг координатору:** выполнить доступ к CoreSimulator/ADB вне sandbox на изолированном Mac runner; предоставить имена симулятора/emulator serial и отдельный fixture host/port. Не запускать оригинальное приложение с текущим bundle/package ID. После этого снять перечисленные артефакты и пройти native матрицу.

## Итог

**FINAL STATUS: PARTIAL / BLOCKED для полной приёмки.** Целевой финансовый API, приватность, расчёты, additive migration, frontend harness и локальная нагрузка PASS на synthetic fixtures. Полная проверка API с UI на одном runtime, native mobile, marketplace counters и критические регрессии приложения не подтверждены. Изменения остаются на исходном HEAD незакоммиченными. Не готово к merge, release, QA2 или production.

## Независимая приёмка на Mac, 20.12.2026
- Проверил фактическую причину scope SHA-FAIL: diff ProfileScreen.js от PR810 до контрольного HEAD содержит только согласованное изменение подписи/accessibilityHint карточки финансов для двух ролей. Обновил ровно SHA ProfileScreen.js в expense-workspace-approved-scope.json; добавил ссылку на поведенческий тест, остальные защитные SHA неизменны. Адресный набор 32/32 PASS.
- Полный npm run test:unit повторно: 2099 PASS/2 FAIL, оба таймаута stub workflow readiness в параллельном запуске. Изолированный tests/frontend/test_qa2_readiness_behavior.mjs — 11/11 PASS. Полный набор с --test-concurrency=4, тем же loader и glob — 2101/2101 PASS за 32.9 s, проверки не ослаблены.
- Добавил loopback-only bridge к реальному workspace router/SQLite fixture (backend/tests/finance_e2e_bridge.py), новый Playwright tests/e2e/finance-v2-real-api.spec.js. Синтетическая auth/нефинансовая часть, внешние запросы блокируются, DB_PATH задаётся до импорта модулей. В реальном UI сохранил расход 1500 KZT и доход 3000 KZT, API подтвердил net 1500 KZT; после reload реальный journal содержит 2 записи. Итог повторного запуска на финальной версии bridge — 1/1 PASS (4.6s), PNG /private/tmp/urtruck-finance-real-api-final-evidence. Известный фоновой market-expiry шум неполной fixture не является проверкой marketplace. Bridge остановлен после теста.
- Предыдущие 75/75 backend и 1/1 mock web E2E остаются на неизменённых исходниках приложения; новый код bridge/теста не меняет продукт. Native на текущем кандидате не установлен/не проверен. Устройства доступны из авторизованного Mac terminal, но безопасная native сборка и вход с изоляцией API/базы/файлов ещё не доказаны. Не выпускать, не обновлять существующую установленную production сборку.
