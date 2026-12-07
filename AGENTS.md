# AGENTS.md

Этот файл — точка входа для AI-ассистентов (Codex, Claude Code, Cursor и т.п.),
работающих в этом репозитории.

**До любой работы обязательно прочитать:**

1. [`docs/ENGINEERING_CONSTITUTION.md`](docs/ENGINEERING_CONSTITUTION.md) — главный anti-regression протокол;
2. [`docs/GOLDEN_BASELINE.md`](docs/GOLDEN_BASELINE.md) — подтверждённые known-good блоки и текущие регрессии;
3. [`CLAUDE.md`](CLAUDE.md) — архитектура и специальные правила проекта;
4. [`docs/release/APP_VERSIONING.md`](docs/release/APP_VERSIONING.md) — постоянная нумерация версий и сборок для магазинов.

Если документы расходятся, фактический проверенный Golden Baseline и более новое
явное решение владельца имеют приоритет. До изменения кода обязателен PRE-FLIGHT.

**Основной архитектурный источник — [`CLAUDE.md`](CLAUDE.md).** Прочитать его
целиком перед началом работы: архитектура фронтенда/бэкенда, правила UI,
Graphify-gated changes (обязательный процесс перед правками навигации,
FeedScreen/MyTripsScreen, i18n, backend registration, chat/deal room,
attachments, database logic), режимы MOCK/REAL и т.д. Всё, что написано там,
действует независимо от того, каким инструментом ведётся работа, кроме явно
устаревшей секции CLAUDE.md про временное отключение Android background
location — актуальный канон ниже имеет приоритет.

## Актуальный канон Android GPS — проверять перед любой правкой геолокации

### Фоновая геолокация Android включена для активного рейса

Источник истины для release-flow:
`docs/release/google-play-background-location.md`.

Текущая архитектура UrTruck использует `expo-location` background task для
GPS-контроля активного многодневного рейса. Поэтому Android-сборка должна
сохранять согласованно:

- `ACCESS_FINE_LOCATION` / `ACCESS_COARSE_LOCATION`;
- `ACCESS_BACKGROUND_LOCATION`;
- `FOREGROUND_SERVICE` / `FOREGROUND_SERVICE_LOCATION`;
- `isAndroidForegroundServiceEnabled: true`;
- `isAndroidBackgroundLocationEnabled: true`.

Permission-flow запускается **только** после явного действия водителя
**«Начать рейс»** внутри принятой сделки. До Android runtime permission
обязательно показывается prominent disclosure UrTruck, который объясняет
collection, sharing, background use и stop condition. После foreground grant
Android запрашивается background location / «Разрешить всегда». Сделка не
может перейти `accepted → in_progress`, пока permission-flow не завершился
успешно.

Все входы в принятую сделку обязаны использовать
`src/components/deal/DealWorkspaceRoute.js`, который монтирует
`DealLocationPermissionGate → DealWorkspaceScreenV2`. Нельзя импортировать
`DealWorkspaceScreenV2` напрямую из другого screen-файла: это снова создаст
`disclosure_host_unavailable` при Start trip.

Background hook не имеет права самостоятельно показывать permission prompt.
Tracking должен останавливаться после завершения/отмены рейса и не должен
обещать автоматическую работу после force-stop/termination процесса.

**Google Play:** сборку с `ACCESS_BACKGROUND_LOCATION` нельзя считать готовой
к публикации, пока Background location declaration, FGS location declaration,
privacy policy, store listing и актуальное Android demo-video не соответствуют
фактическому AAB. Перед каждым release повторно сверять официальную политику
Google Play и checklist из `docs/release/google-play-background-location.md`.

## Единый путь разработки и выпуска — решение владельца 06.12.2026

Единственная постоянная ветка продукта — `main`. Все изменения проходят PR в main.
Официальное название для общения и документации — «Тестовая среда UrTruck»;
это существующая изолированная тестовая среда, а не отдельный продукт.
Постоянная ветка разработки для неё не используется. Исторические технические
идентификаторы `qa2` в адресах, сервисах и настройках сохраняются до отдельно
проверенной миграции: переименование в тексте их не меняет.
Тестовый deploy и сборки получают полный принятый SHA main. Боевой выпуск
использует тот же SHA после приёмки и отдельного разрешения владельца.
Исторические примеры автоматического deploy и номера PR выше не являются
действующим разрешением. См. `docs/release/MAIN_MIGRATION_20261206.md`.
Production-данные, очередь, источники и сроки не изменять в рамках переноса.
