# Border UX V3 — PRE-FLIGHT 2026-12-20

## Исходное состояние

- Branch: `feat/border-ux-v3-20261220`.
- Исходный HEAD: `16ae3894e8184e6cd909a220286693a79ffe9e63`.
- Исходный `git status`: только посторонняя untracked-ссылка `node_modules` на dependency tree соседнего QA worktree; не изменялась и не включается в commit.
- Production SHA: UNKNOWN.
- Finance worktree checkpoint `9f87a6db` и ветки не изменять.

## Known-good

- До начала задачи пользователь сообщил о 1792/1792 frontend-тестах и изолированном web E2E на предыдущем кандидате; эти PASS не переносить на новый исходник.
- Исторический Border checkpoint `docs/qa/border-ux-v3-20261220/acceptance.md` фиксирует предыдущие lint, 46 целевых тестов, web export и один синтетический mobile E2E на тогдашнем SHA. Его screenshots не являются доказательством текущего SHA.
- Этот исходник повторно проверен ниже: полный frontend набор 2099/2099, lint, export, i18n и theme contrast.

## Scope и защищённые области

- Меняются: `QueueScreenLazyV2`, чистая логика календарной сетки/переводов, Border frontend tests, изолированный Playwright fixture и этот QA checkpoint.
- Защищены: backend/API semantics, база и пользовательские записи, auth/session/access control, навигационные маршруты, deal/FSM, push scheduling, GPS permissions, finance, credentials, production/QA2, CI deployments и stores.
- Тестовые даты/машины/сделки/счётчики существуют только внутри synthetic Playwright fixture. Реальные записи и endpoints не менялись.

## Проверки

- `npm run test:unit`: 2099/2099 PASS.
- `npm run lint`: PASS, 703 active JS files parsed.
- `npm run build:web`: PASS, 1 bundle и 8 обязательных статических источников.
- `npm run qa:i18n`: PASS, 2048 ключей в каждом из 9 языков; пропусков в точках вызова нет.
- `npm run qa:theme-contrast`: PASS для светлой и тёмной палитр.
- Финальный `npx playwright test tests/e2e/border-v3-design.spec.js --output=docs/qa/border-ux-v3-20261220/evidence/playwright-final`: BLOCKED до запуска теста — loopback listener завершился `listen EPERM: operation not permitted 127.0.0.1`. Нет screenshots текущей сборки и PASS по браузерному поведению.
- Native acceptance: BLOCKED. `xcrun simctl list devices available` не смог подключиться к CoreSimulatorService (`Connection refused`), runtime-устройства не перечислены. Не пытался ставить бинарник и не трогал существующие приложения/устройства.
- Счётчики внешних грузов, внешних машин и собственных грузов/рейсов: **не измерено** для обеих ролей. Среда — локальная synthetic fixture без авторизованного live API и без согласованной боевой выдачи; время проверки — 2026-12-20 01:54 Asia/Almaty. Значение board count в тестовой fixture синтетическое и к этим счётчикам не относится.
- Логи: `docs/qa/border-ux-v3-20261220/logs/`. Ранее сохранённые скриншоты — исторические synthetic evidence, не текущий исходник.

## Rollback

Откатить только локальный scoped commit этой задачи через `git revert <commit-sha>`. Изменений базы, сервера, настроек окружения и данных нет; восстановление данных не требуется.
