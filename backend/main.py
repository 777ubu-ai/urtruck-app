"""UrTruck Security API — точка входа."""
import os
import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))

# Загрузка .env (до всех imports которые читают env).
# Аудит (Этап 1, побочный эффект): раньше .env БЕЗУСЛОВНО перезаписывал
# os.environ — переменная, заданная снаружи (например DB_PATH=/tmp/test.db
# перед запуском тестов), тихо терялась, и тесты/изолированные прогоны
# незаметно подключались к тому DB_PATH, что лежит в .env. Теперь .env
# заполняет ТОЛЬКО отсутствующие переменные (`setdefault`) — внешнее
# окружение всегда в приоритете, как и положено для 12-factor конфигурации.
_env = Path(__file__).resolve().parent / ".env"
if _env.exists():
    for line in _env.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            k, v = line.split("=", 1)
            os.environ.setdefault(k.strip(), v.strip())

# Guard: тестовый прогон (ENV=test) не должен иметь возможность случайно
# подключиться к продовому DB_PATH (сервер — /home/ubuntu/...). Если это
# произошло — это либо забытый export DB_PATH в CI/локальном шелле, либо
# .env с прод-путём, подхваченный по ошибке. Роняем процесс немедленно,
# не даём ему стартовать против чужих данных.
_ENV_NAME = os.getenv("ENV", os.getenv("URTRUCK_ENV", "production")).strip().lower()
_DB_PATH_RAW = os.getenv("DB_PATH", "/home/ubuntu/urtruck/backend/database/security.db")
_PROD_DB_MARKERS = ("/home/ubuntu/",)


def _masked_db_path(path: str) -> str:
    """Путь к БД в логах — не секрет, но не печатаем полную серверную
    структуру директорий (окружение/пользователи хоста) без необходимости."""
    p = Path(path)
    parts = p.parts[-2:] if len(p.parts) >= 2 else p.parts
    return ".../" + "/".join(parts) if parts else str(path)


if _ENV_NAME == "test" and _DB_PATH_RAW.startswith(_PROD_DB_MARKERS):
    print(
        f"[startup] ФАТАЛЬНО: ENV=test, но DB_PATH указывает на серверный "
        f"путь ({_masked_db_path(_DB_PATH_RAW)}). Тестовый прогон против "
        f"production/server-like пути запрещён — завершаю процесс.",
        flush=True,
    )
    sys.exit(1)

print(f"[startup] ENV={_ENV_NAME} DB_PATH={_masked_db_path(_DB_PATH_RAW)}", flush=True)

# Sentry init — как можно раньше, до создания FastAPI app, чтобы ловить
# ошибки startup. Если SENTRY_DSN пуст — graceful no-op.
# См. docs/cgr/DECISIONS.md §2.
# DSN проекта urtruck-backend (Sentry). Не секрет в строгом смысле (DSN нужен
# только для приёма событий, spike-protection включён), репозиторий приватный —
# держим значением по умолчанию, чтобы мониторинг работал сразу после деплоя
# без ручной правки .env на сервере. Через env SENTRY_DSN можно переопределить
# (например, отключить, задав пустую строку).
#
# §24 hardening (2026-09-14): the committed default DSN used to apply
# regardless of _ENV_NAME (computed above) — every `from main import app`
# (every pytest run, every isolated/CI backend, every agent session in this
# repo) sent real telemetry to the production Sentry project, and tagged it
# environment="production" (also a hardcoded default, ignoring _ENV_NAME)
# even when the process was actually ENV=test. That both floods the real
# dashboard with CI/test noise and mislabels it as production, which is
# actively misleading for anyone triaging real production errors there.
# Fix: the committed default DSN is only used when _ENV_NAME is genuinely
# "production"; test/dev/preview stay silent unless an operator explicitly
# sets SENTRY_DSN (e.g. a staging project) — and in that opt-in case the
# environment tag now defaults to the real _ENV_NAME instead of a hardcoded
# "production", so events land correctly labeled either way.
_DEFAULT_SENTRY_DSN = "https://18453143e7167ce08c98f2ce0d90bfd2@o4511743497273344.ingest.de.sentry.io/4511743527354448"
_sentry_dsn_override = os.getenv("SENTRY_DSN", "").strip()
_sentry_dsn = _sentry_dsn_override or (_DEFAULT_SENTRY_DSN if _ENV_NAME == "production" else "")
if _sentry_dsn:
    try:
        import sentry_sdk
        from sentry_sdk.integrations.fastapi import FastApiIntegration

        sentry_sdk.init(
            dsn=_sentry_dsn,
            environment=os.getenv("SENTRY_ENVIRONMENT", _ENV_NAME),
            traces_sample_rate=float(os.getenv("SENTRY_TRACES_SAMPLE_RATE", "0.1")),
            integrations=[FastApiIntegration()],
            send_default_pii=False,  # ИИН/ФИО водителей в Sentry не уходят
        )
        print("[sentry] initialized", flush=True)
    except Exception as e:
        print(f"[sentry] init failed (continuing without): {e}", flush=True)
else:
    print(f"[sentry] skipped (env={_ENV_NAME!r}, no SENTRY_DSN override)", flush=True)

from typing import Optional

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request as StarletteRequest
from services.form_limits import FormLimitsMiddleware


class SecurityHeadersMiddleware(BaseHTTPMiddleware):
    """Добавляет базовые security-заголовки ко всем ответам."""
    async def dispatch(self, request: StarletteRequest, call_next):
        response = await call_next(request)
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["X-Frame-Options"] = "DENY"
        response.headers["X-XSS-Protection"] = "1; mode=block"
        response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
        return response

from api.routes import router
from api.admin import admin_router
from api.admin_control import control_router
from api.presence import presence_router
from api.registration import reg_router
from api.social_auth import social_auth_router
from api.driver_registration import driver_reg_router
from api.vehicles import router as vehicles_router
from api.reviews import reviews_router
from api.push import push_router, start_deferred_migrations
from api.qr import qr_router
from api.telegram_webhook import tg_webhook_router
from api.documents import docs_router
from api.favorites import fav_router
from api.borders import borders_router
from api.metrics import metrics_router, MetricsMiddleware
from api.leaderboard import leader_router
from api.saved_searches import ss_router
from api.marketplace import mp_router
from api.public_share import share_router
from api.chat import chat_router
from api.deal_room import deal_room_router
from api.notifications import notif_router
from api.profile import profile_router
from api.auth_otp import auth_otp_router
from api.qa import qa_router
from api.routing import routing_router
from database import db
from database import registration_dal
from database import reviews_dal
from database import consent_dal
from api.runtime_errors import install_runtime_error_handlers
from blacklist import manager as blacklist_mgr
from services import storage_service

import os

# API schema can enumerate sensitive internal endpoints. It is available only
# outside production; operators use the authenticated admin panel instead.
_IS_PRODUCTION = (os.getenv("URTRUCK_ENV") or os.getenv("ENV") or "production").strip().lower() == "production"
app = FastAPI(
    title="UrTruck Security API",
    version="2.0",
    description="Регистрация водителей, Scoring, Blacklist, OCR, Reviews, Push, Borders, QR, Documents",
    docs_url=None if _IS_PRODUCTION else "/docs",
    redoc_url=None if _IS_PRODUCTION else "/redoc",
    openapi_url=None if _IS_PRODUCTION else "/openapi.json",
)
install_runtime_error_handlers(app)

ALLOWED_ORIGINS = os.getenv(
    "CORS_ORIGINS",
    "http://localhost:8081,http://localhost:19006,http://185.22.65.11:8080,https://185.22.65.11:8443"
).split(",")

app.add_middleware(FormLimitsMiddleware)
app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "Accept", "Accept-Language"],
    expose_headers=["X-Total-Count"],
)
app.add_middleware(MetricsMiddleware)
app.add_middleware(SecurityHeadersMiddleware)

# Версия для мягкого обновления
import time as _time
BUILD_VERSION = "1.0.50"
BUILD_TIME = _time.strftime("%Y-%m-%d %H:%M", _time.gmtime())

@app.get("/api/version")
def get_version():
    return {"version": BUILD_VERSION, "build_time": BUILD_TIME}

app.include_router(router, prefix="/api/v1")
app.include_router(reg_router, prefix="/api/v1/register")
app.include_router(social_auth_router, prefix="/api/v1/register/social")
app.include_router(driver_reg_router, prefix="/api/v1/driver/registration")
app.include_router(vehicles_router, prefix="/api/v1/driver/vehicles")
app.include_router(reviews_router, prefix="/api/v1/reviews")
app.include_router(push_router, prefix="/api/v1/push")
app.include_router(qr_router, prefix="/api/v1/qr")
app.include_router(tg_webhook_router, prefix="/api/v1/telegram")
app.include_router(docs_router, prefix="/api/v1/docs")
app.include_router(fav_router, prefix="/api/v1/favorites")
app.include_router(borders_router, prefix="/api/v1/borders")
app.include_router(leader_router, prefix="/api/v1/leaderboard")
app.include_router(mp_router, prefix="/api/v1/market")
# Browser-facing cargo links are intentionally separate from the API. nginx
# proxies only this exact public path, while all other SPA routes stay static.
app.include_router(share_router)
app.include_router(chat_router, prefix="/api/v1/chat")
# Deal Room foundation — новые endpoints (/chat/conversations, /deals/{id}/timeline,
# /support/escalate) под /api/v1. Старые /chat/rooms, /chat/messages не трогаются.
app.include_router(deal_room_router, prefix="/api/v1")
app.include_router(notif_router, prefix="/api/v1/notifications")
app.include_router(profile_router, prefix="/api/v1/users")
from api.driver_expenses import router as expenses_router, init_expenses_schema
app.include_router(expenses_router, prefix="/api/v1/driver/expenses")
from api.expense_workspace import router as expense_workspace_router, init_workspace_schema
app.include_router(expense_workspace_router, prefix="/api/v1/expense-workspace")
from api.external_freight import router as external_freight_router
app.include_router(external_freight_router, prefix="/api/v1/external-freight")
app.include_router(auth_otp_router, prefix="/api/auth")
app.include_router(ss_router, prefix="/api/v1/searches")
app.include_router(qa_router, prefix="/api/v1/qa")
app.include_router(routing_router, prefix="/api/v1/routing")
app.include_router(metrics_router, prefix="")
app.include_router(control_router, prefix="/api/v1/admin/control")
app.include_router(presence_router, prefix="/api/v1/presence")
app.include_router(admin_router, prefix="/admin")

# Приватная раздача локального storage (только provider=local).
# Публичный StaticFiles УБРАН: документы водителя и вложения больше не
# отдаются анонимно. Файл выдаётся ТОЛЬКО по валидной подписанной ссылке
# (?exp=&sig=, см. services/file_signing.py) — иначе 403. Подпись ставится
# на выходе для владельца (/me) и админа (Basic Auth); в БД сырой путь.
if storage_service.PROVIDER == "local":
    storage_service.LOCAL_ROOT.mkdir(parents=True, exist_ok=True)

    # Production nginx exposes this handler under /security/storage; keep the
    # same signed endpoint available when the isolated QA backend is reached
    # directly on :8001.
    @app.get("/storage/{path:path}")
    @app.get("/security/storage/{path:path}")
    def serve_signed_storage(path: str, exp: Optional[str] = None, sig: Optional[str] = None):
        from services import file_signing
        # Path-traversal: резолвим и требуем, чтобы путь остался внутри LOCAL_ROOT.
        root = storage_service.LOCAL_ROOT.resolve()
        try:
            full = (root / path).resolve()
        except (OSError, ValueError, RuntimeError):
            raise HTTPException(status_code=403, detail="Forbidden")
        if full != root and root not in full.parents:
            raise HTTPException(status_code=403, detail="Forbidden")
        # Подпись обязательна и должна быть валидной (HMAC + не истекла).
        if not file_signing.verify(path, exp, sig):
            raise HTTPException(status_code=403, detail="Invalid or missing signature")
        if not full.is_file():
            raise HTTPException(status_code=404, detail="Not found")
        # §21 hardening (2026-09-14): these are private per-user documents
        # (driver license/selfie/vehicle docs, chat attachments) reached via
        # a signature+exp query string, not an auth header — without an
        # explicit no-store a shared/CDN cache sitting in front of this
        # endpoint, or the requesting browser's own disk cache, could retain
        # the bytes past the signature's TTL or hand them to a different
        # client on a cache hit keyed loosely on the path. FileResponse sets
        # no Cache-Control by default, so this must be explicit.
        return FileResponse(
            str(full),
            headers={"Cache-Control": "private, no-store", "Pragma": "no-cache"},
        )


@app.on_event("startup")
def startup():
    # Production guard: never start with mock, default, or unsafe settings
    # for authentication and users' documents.
    try:
        from services.env_check import enforce_production_env
        enforce_production_env()
    except RuntimeError:
        raise
    except Exception as e:
        print(f"[env-check] guard failed: {e}", flush=True)
    db.init_db()
    registration_dal.init_registration_schema()
    from database import vehicles_dal
    vehicles_dal.init_vehicles_schema()
    init_expenses_schema()
    init_workspace_schema()
    from database.external_freight_dal import init_schema as init_external_freight_schema
    if os.getenv("EXTERNAL_FREIGHT_FEED_ENABLED", "false").strip().lower() in {"1", "true", "yes"}:
        # Владелец может закрепить снимок TEST без переписывания его строк при рестарте.
        preserve_snapshot = (_ENV_NAME == "test" and os.getenv("ENV") == "test"
                             and os.getenv("URTRUCK_PRESERVE_TEST_FEED_SNAPSHOT", "").lower() == "true")
        init_external_freight_schema(reconcile_publication=not preserve_snapshot)
    # api.chat импортируется при регистрации роутеров, когда новая БД ещё не
    # имеет registration-схему. Создаём special users только после неё;
    # операция идемпотентна для существующих БД.
    from api.chat import _ensure_special_users
    _ensure_special_users()
    reviews_dal.init_reviews_schema()
    consent_dal.init_consent_schema()
    blacklist_mgr.seed_demo_blacklist()

    # CGR schema всегда. Каталог КПП — локальный authoritative baseline и
    # обязан существовать независимо от доступности live-CGR. CGR может
    # дополнить/обновить его позже, но не должен оставлять Queue пустым на
    # свежей QA/production-БД.
    from database import cgr_dal
    # Queue API требует эту схему даже когда optional CGR workers не могут
    # стартовать из-за неполной runtime-конфигурации.
    cgr_dal.init_cgr_schema()
    # The authenticated watch API is available even without CGR polling.
    # Use the existing idempotent, subscription-preserving migration.
    from cgr import queue_watch
    queue_watch.init_schema()
    try:
        from cgr.settings import cgr_settings
        n = cgr_dal.seed_border_checkpoints_from_legacy()
        mode = "CGR live update enabled" if cgr_settings.feature_enabled else "CGR live update disabled"
        print(f"[startup] CGR schema applied, authoritative border catalogue seeded: +{n}; {mode}", flush=True)
    except Exception as e:
        # Отсутствие CGR-секрета не должно оставлять Queue без таблиц. Legacy
        # catalogue локален, идемпотентен и сохраняет read-only просмотр
        # границ до настройки CGR.
        n = cgr_dal.seed_border_checkpoints_from_legacy()
        print(f"[startup] CGR config unavailable; legacy catalogue seeded: +{n}; {e}", flush=True)

    # Deal Room foundation — схема + backfill участников из chat_rooms.
    # Идемпотентно, безопасно при повторе; старый чат не затрагивается.
    try:
        from database import deal_room_dal
        deal_room_dal.init_deal_room_schema()
        bf = deal_room_dal.backfill_participants()
        print(f"[startup] Deal Room schema applied, participants backfilled: +{bf}", flush=True)
    except Exception as e:
        print(f"[startup] Deal Room schema init failed (continuing): {e}", flush=True)
    # PR-D1 (build 18): идемпотентная миграция PRO-колонок водителя.
    # _ensure_columns делает ALTER TABLE add-if-missing для 9 колонок
    # (city, about, legal_form, china_experience_years, favorite_borders,
    # emergency_contact, passport_intl_url, tir_book_url, cmr_insurance_url).
    # Запускается на каждом старте — безопасно благодаря PRAGMA-проверке.
    try:
        from api.profile import _ensure_columns as _ensure_pro_columns
        _ensure_pro_columns()
        print("PRO columns ensured")
    except Exception as e:
        print(f"PRO columns migration failed: {e}", flush=True)
    # DB optimization indexes
    try:
        from database.db import get_conn
        idx_sql = Path(__file__).resolve().parent / "database" / "optimize_indexes.sql"
        if idx_sql.exists():
            with get_conn() as c:
                c.executescript(idx_sql.read_text(encoding="utf-8"))
                c.commit()
            print("DB indexes optimized")
    except Exception as e:
        print(f"Indexes failed: {e}")

    # Telegram bot polling
    print(f"[startup] TELEGRAM_BOT_TOKEN = {'SET' if os.getenv('TELEGRAM_BOT_TOKEN') else 'EMPTY'}", flush=True)
    try:
        from services.telegram_bot import start_bot
        start_bot()
        print("[startup] TG bot started OK", flush=True)
    except Exception as e:
        import traceback
        print(f"[startup] TG bot FAILED: {e}", flush=True)
        traceback.print_exc()
    # Background jobs (backup, reminders, parser). Singleton/lock protected.
    try:
        from scheduler.jobs import start_scheduler
        background_scheduler = start_scheduler()
        if background_scheduler is not None:
            print("[startup] generic scheduler started", flush=True)
        else:
            print("[startup] generic scheduler skipped/owned by another process", flush=True)
    except Exception as e:
        print(f"[startup] generic scheduler FAILED (continuing): {e}", flush=True)

    # CGR scheduler (AsyncIOScheduler, separate from existing BackgroundScheduler).
    # Стартует только если CGR_FEATURE_ENABLED=true И CGR_IIN_SALT задан.
    try:
        from scheduler import cgr_jobs
        sched = cgr_jobs.start()
        if sched is not None:
            print("[startup] CGR scheduler started", flush=True)
        else:
            print("[startup] CGR scheduler skipped (feature disabled or settings missing)", flush=True)
    except Exception as e:
        print(f"[startup] CGR scheduler FAILED (continuing): {e}", flush=True)

    print("=" * 50)
    print("UrTruck Security API started on port 8001")
    print("  API:        http://localhost:8001/api/v1")
    print("  Docs:       http://localhost:8001/docs")
    print("  Admin:      http://localhost:8001/admin")
    print("=" * 50)
    # Legacy push_delivery_log indexes can be large. Start their idempotent
    # completion only after the FastAPI startup hook returns, so the health
    # endpoint can bind before the background DDL scans old production data.
    start_deferred_migrations()


@app.on_event("startup")
def finish_deferred_push_migrations():
    # Тяжёлый индекс старой БД не задерживает открытие HTTP-порта.
    start_deferred_migrations()


@app.on_event("shutdown")
async def shutdown():
    """Корректная остановка CGR-scheduler и httpx-клиента."""
    try:
        from scheduler.jobs import stop_scheduler
        stop_scheduler()
    except Exception as e:
        print(f"[shutdown] stop_scheduler failed: {e}", flush=True)
    try:
        from scheduler import cgr_jobs
        cgr_jobs.stop()
    except Exception as e:
        print(f"[shutdown] cgr_jobs.stop failed: {e}", flush=True)
    try:
        from cgr.client import cgr_client
        await cgr_client.close()
    except Exception as e:
        print(f"[shutdown] cgr_client.close failed: {e}", flush=True)


@app.get("/")
def root():
    return {
        "service": "UrTruck Security",
        "version": "1.0",
        "api": "/api/v1",
    }


# §25 hardening (2026-09-14): a `@app.get("/health")` used to be defined
# here too. It was PURE DEAD CODE: api/metrics.py's `metrics_router` (which
# also defines GET /health) is include_router()'d above, before this point
# in the file runs, and FastAPI/Starlette match routes in registration
# order -- so metrics_router's handler has always been the one actually
# serving every real /health request; this one never executed. Rather than
# leave a second, silently-unreachable /health definition as a trap for the
# next person who edits "the" health check and wonders why their change has
# no effect, the DB-reachability check this handler was going to add lives
# in api/metrics.py's health_detailed() instead -- the one that is live.


@app.get("/api/v1/system/info")
def system_info():
    """Режимы работы подсистем MVP."""
    import os
    from services import otp_service
    from api import routing as routing_api
    from biometrics.liveness import info as face_info
    from config import BETA_MODE
    env = os.getenv("URTRUCK_ENV", "").strip().lower() or "unset"
    # QA-аудит P1-1: явный флаг опасной конфигурации — BETA_MODE=true на
    # проде означает, что универсальный OTP-код принимает любой номер.
    # Деплой-чеклист и мониторинг ловят это одним GET.
    beta_bypass_on_prod = bool(BETA_MODE and env == "production")
    return {
        "env": env,
        "beta_mode": BETA_MODE,
        "beta_bypass_on_prod": beta_bypass_on_prod,
        "otp": otp_service.info(),
        "face": face_info(),
        "storage": storage_service.info(),
        # Hardening B (2026-09-14): routing provider config presence (no
        # key values) — see backend/api/routing.py's info().
        "routing": routing_api.info(),
    }


if __name__ == "__main__":
    import uvicorn
    import config
    uvicorn.run(app, host=config.API_HOST, port=config.API_PORT)
