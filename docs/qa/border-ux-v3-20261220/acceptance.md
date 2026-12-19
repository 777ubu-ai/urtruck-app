# Border UX V3 — checkpoint (PARTIAL, source checks PASS)

## Реализация

- Календарь в деталях КПП отображает все дни месяца в сетке из 7 колонок с понедельника, локализованными сокращениями дней недели и доступной навигацией по месяцам, для которых есть записи источника.
- Availability показывается из фактического поля выбранного тарифа (`standard_free`/`premium_free`). Дата без записи, запись без числового остатка, нулевой остаток и выходной имеют разные значения/обозначения и легенду. Ячейки календарной сетки не создают слоты.
- Сохранены компактная горизонтальная календарная лента, MRP-тарифы, retry и видимое время источника с UTC.
- Детали брони получили компактную иерархию госномер → статус → КПП → дата/часовой пояс. Прошедшее начало отображается как «окно началось», а revoked/annulled/overdue/entered/crossed — состоянием из ответа; продолжительность брони не выводится без подтверждённой границы окна.
- Время последней проверки показано с UTC; время напоминания — с часовым поясом UTC+05:00. Серверная семантика расписаний не менялась.
- Новые тексты календаря и навигации/статуса покрыты RU, KK, EN, ZH, TR, UZ, KY, TG, BE. Имеющиеся собственные машины и сохранённые номера остаются отдельными списками; access checks не изменены.
- Shipper deal/GPS, роли, dark theme, mobile widths, offline/error/loading, reminders и filters добавлены в synthetic E2E fixture, но финально браузером не приняты из-за запрета loopback listener.

## Проверки на текущем рабочем дереве

- `npm run test:unit` — **2099/2099 PASS**.
- `npm run lint` — **PASS**, проверено 703 active JavaScript files.
- `npm run build:web` — **PASS**, Expo web export: 1 bundle и 8 обязательных статических источников.
- `npm run qa:i18n` — **PASS**, 2048 ключей для каждого из девяти языков, пропусков нет.
- `npm run qa:theme-contrast` — **PASS**, светлая и тёмная палитры.
- Playwright: **BLOCKED, не PASS**. Финальная попытка завершилась до открытия страницы: `listen EPERM: operation not permitted 127.0.0.1`. Лог: `logs/border-web-e2e-final.log`. Поэтому на финальном исходнике нет browser screenshots и не подтверждены размеры 320/390/desktop, обе роли, реальный dark runtime, retries и repeated reminders.
- Native iOS/Android: **BLOCKED, не PASS**. CoreSimulatorService отказал в соединении; подходящего disposable simulator/runtime не найдено. Существующие приложения не менялись.
- Счётчики внешних грузов, внешних машин и отдельно пользовательских объявлений для driver/client и боевой выдачи: **не измерено**. Проверка проводилась в локальной изолированной synthetic fixture без live auth/API. Время: 2026-12-20 01:54 Asia/Almaty. Fixture board count синтетический и не используется как рыночный счётчик.
- Не выполнялись: backend/production API проверки, физические устройства, QA2/production deploy, store upload, real DB mutations. Production SHA остаётся UNKNOWN.

## Evidence

- Точные логи: `logs/frontend-unit-final.log`, `logs/lint-final.log`, `logs/web-export-final.log`, `logs/i18n-smoke.log`, `logs/theme-contrast.log`, `logs/border-web-e2e-final.log`.
- `evidence/playwright-final/` содержит только контекст блокировки до запуска. Ранее сохранённые `evidence/border-*.png` — synthetic screenshots предыдущей реализации, не скриншоты этого source candidate.
- Preflight и rollback: `preflight.md`.

## Итог

Source-level finish: **PASS**. Полная приёмка UI/native: **PARTIAL/BLOCKED** до успешного изолированного Playwright прогона на том же commit и native acceptance на disposable runtime. Новых backend или reminder semantics не вносилось.

## Independent acceptance on authorized Mac (02:00–02:02 Asia/Almaty)
Explicit web aria-checked added to reminder control; after this change exact web export and isolated Playwright: 1/1 PASS, including both roles, booking, repeated reminders, calendar tariff/month, 320/390/1440 px, retry/offline, board filters and dark shipper view. Ten synthetic screenshots under evidence/owner-final. Final unit 2099/2099, lint PASS. Native device acceptance not asserted. QA2 host returns 502; no environment or data changed.
