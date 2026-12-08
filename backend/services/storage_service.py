"""Storage service — приватный Supabase/S3 + локальный FS только для dev.

Provider выбирается через env STORAGE_PROVIDER=local|supabase|s3.
"""
import os
import re
import tempfile
import uuid
import time
import threading
from collections import OrderedDict
from contextlib import contextmanager
from pathlib import Path
from typing import Iterator, Optional
from urllib.parse import unquote, urlsplit

import httpx

PROVIDER = os.getenv("STORAGE_PROVIDER", "local")
_RUNTIME_ENV = (os.getenv("URTRUCK_ENV") or os.getenv("ENV") or "production").strip().lower()
_PROD = _RUNTIME_ENV == "production"

_env = os.getenv("ENV", os.getenv("APP_ENV", "production")).strip().lower()
_default_root = (
    Path(tempfile.gettempdir()) / "urtruck-storage"
    if _env in {"test", "testing", "dev", "development", "local", "ci"}
    else Path("/home/ubuntu/urtruck-security/storage")
)
LOCAL_ROOT = Path(os.getenv("STORAGE_LOCAL_ROOT", str(_default_root))).expanduser()
LOCAL_PUBLIC_BASE = os.getenv("STORAGE_LOCAL_PUBLIC_BASE", "/security/storage")


def signed_local_public_base() -> str:
    base = LOCAL_PUBLIC_BASE.rstrip("/")
    if _RUNTIME_ENV in {"qa", "qa2", "staging"} and base == "/qa2/storage":
        return "/api/v1/storage"
    return base


SUPABASE_URL = os.getenv("SUPABASE_URL", "")
SUPABASE_KEY = os.getenv("SUPABASE_SERVICE_KEY", "")
SUPABASE_BUCKET = os.getenv("SUPABASE_BUCKET", "urtruck-docs")
_SUPABASE_REF_PREFIX = "supabase://"

S3_BUCKET = os.getenv("S3_BUCKET", "")
S3_REGION = os.getenv("S3_REGION", "eu-central-1")

_SAFE_SEGMENT_RE = re.compile(r"[^A-Za-z0-9_-]+")
_SAFE_EXT_RE = re.compile(r"[^A-Za-z0-9]+")

# Подпись нужна после проверки доступа в API, но не на каждом poll чата.
# Кеш ограничен по памяти и времени; URL обновляется задолго до истечения.
_SIGNED_URL_CACHE = OrderedDict()
_SIGNED_URL_CACHE_LOCK = threading.Lock()
_SIGNED_URL_LOCKS = tuple(threading.Lock() for _ in range(32))
_SIGNED_URL_CACHE_LIMIT = 1024


class StorageSaveError(RuntimeError):
    """Raised when the configured durable storage rejects an object."""

    def __init__(self, message: str, *, provider: str = "", status_code: int | None = None, detail: str = ""):
        super().__init__(message)
        self.provider = provider
        self.status_code = status_code
        self.detail = detail


class PrivateFileTooLargeError(ValueError):
    """Приватный файл превышает установленный предел выдачи."""


def _safe_segment(value: str, fallback: str) -> str:
    cleaned = _SAFE_SEGMENT_RE.sub("-", str(value or "").strip()).strip("-_")
    return cleaned[:64] or fallback


def _safe_ext(value: str) -> str:
    cleaned = _SAFE_EXT_RE.sub("", str(value or "").strip().lstrip(".")).lower()
    return cleaned[:10] or "jpg"


def _gen_key(category: str, ext: str = "jpg") -> str:
    return f"{_safe_segment(category, 'uploads')}/{uuid.uuid4().hex}.{_safe_ext(ext)}"


def _save_local(data: bytes, key: str) -> str:
    root = LOCAL_ROOT.resolve()
    full_path = (root / key).resolve()
    try:
        full_path.relative_to(root)
    except ValueError as exc:
        raise ValueError("Недопустимый путь хранения") from exc
    full_path.parent.mkdir(parents=True, exist_ok=True)
    full_path.write_bytes(data)
    return f"{LOCAL_PUBLIC_BASE}/{key}"


def _save_supabase(data: bytes, key: str, content_type: str) -> str:
    url = f"{SUPABASE_URL}/storage/v1/object/{SUPABASE_BUCKET}/{key}"
    headers = {
        "Authorization": f"Bearer {SUPABASE_KEY}",
        "Content-Type": content_type or "application/octet-stream",
        "x-upsert": "true",
    }
    try:
        r = httpx.post(url, headers=headers, content=data, timeout=30.0)
        r.raise_for_status()
    except httpx.HTTPStatusError as exc:
        body = exc.response.text[:500] if exc.response is not None else ""
        raise StorageSaveError(
            "Supabase Storage rejected the file",
            provider="supabase",
            status_code=exc.response.status_code if exc.response is not None else None,
            detail=body,
        ) from exc
    except httpx.HTTPError as exc:
        raise StorageSaveError("Supabase Storage is unavailable", provider="supabase", detail=str(exc)) from exc
    return f"{_SUPABASE_REF_PREFIX}{SUPABASE_BUCKET}/{key}"


def _split_supabase_ref(value: Optional[str]) -> Optional[tuple[str, str]]:
    if not value or not str(value).startswith(_SUPABASE_REF_PREFIX):
        return None
    rest = str(value)[len(_SUPABASE_REF_PREFIX):]
    bucket, sep, key = rest.partition("/")
    if not sep or not bucket or not key or ".." in key.split("/"):
        return None
    if bucket != SUPABASE_BUCKET:
        return None
    return bucket, key


def is_private_remote_ref(value: Optional[str]) -> bool:
    return _split_supabase_ref(value) is not None


def own_supabase_object_url(value: str) -> tuple[bool, str | None]:
    """Распознать URL объекта своего хранилища и его категорию без подписи."""
    try:
        if not isinstance(value, str) or value != value.strip() or '\\' in value or any(ord(c) < 32 for c in value):
            return True, None
        source, configured = urlsplit(value), urlsplit(SUPABASE_URL)
        if not source.scheme:
            if source.path.startswith('cargo_photos/') and not source.query and not source.fragment:
                parts = source.path.split('/')
                if all(part not in ('', '.', '..') and '%' not in part for part in parts):
                    return True, 'cargo_photos'
            if value.startswith('/qa2/storage/') and LOCAL_PUBLIC_BASE.rstrip('/') != '/qa2/storage':
                path = unquote(source.path)
                parts = path[len('/qa2/storage/'):].split('/')
                if '%' in path or any(part in ('', '.', '..') for part in parts) or len(parts) < 2:
                    return True, None
                return True, parts[0]
            local_prefixes = (LOCAL_PUBLIC_BASE.rstrip('/') + '/', '/security/storage/', '/storage/')
            if not any(value.startswith(prefix) for prefix in local_prefixes):
                return True, None
            path = unquote(source.path)
            if '%' in path or any(part in ('.', '..') for part in path.split('/')):
                return True, None
            return False, None
        if source.scheme in ('http', 'https') and (not source.netloc or not source.netloc.isascii()
                or '\\' in value or '%' in source.netloc or any(ord(c) < 32 for c in value)):
            return True, None
        path = unquote(source.path)
        if '%' in path:
            path = unquote(path)
        if source.scheme in ('http', 'https') and ('%' in path or any(part in ('.', '..') for part in path.split('/'))):
            return True, None
        if source.scheme in ('http', 'https'):
            for prefix in ('/security/storage/', '/qa2/storage/', '/storage/'):
                if path.startswith(prefix) and not path.startswith('/storage/v1/object/'):
                    parts = path[len(prefix):].split('/')
                    return True, parts[0] if len(parts) >= 2 and all(parts) else None
        if (not configured.hostname or not source.hostname or source.scheme not in ('http', 'https')
                or source.hostname.rstrip('.') != configured.hostname.rstrip('.')):
            return False, None
        prefix = configured.path.rstrip('/') + '/storage/v1/object/'
        if not path.startswith(prefix):
            return False, None
        parts = path[len(prefix):].split('/')
        if len(parts) < 4 or parts[0] not in ('sign', 'public', 'authenticated') or parts[1] != SUPABASE_BUCKET:
            return True, None
        if any(part in ('', '.', '..') or '\\' in part or '%' in part for part in parts):
            return True, None
        return True, parts[2]
    except (TypeError, ValueError):
        return (True, None) if isinstance(value, str) and value.lower().startswith(('http:', 'https:', '//')) else (False, None)


def ref_has_purpose(value: Optional[str], categories: set[str]) -> bool:
    """Проверить назначение собственного storage-ref без изменения самого объекта."""
    if not value or not isinstance(value, str) or '%' in value or '\\' in value:
        return False
    parsed = _split_supabase_ref(value)
    if parsed:
        key = parsed[1]
    else:
        path = value.split('?', 1)[0]
        key = None
        for prefix in (LOCAL_PUBLIC_BASE.rstrip('/'), '/security/storage', '/storage'):
            if prefix and path.startswith(prefix + '/'):
                key = path[len(prefix) + 1:]
                break
        if key is None and S3_BUCKET:
            prefix = f'https://{S3_BUCKET}.s3.{S3_REGION}.amazonaws.com/'
            if path.startswith(prefix):
                key = path[len(prefix):]
        if key is None:
            return False
    parts = key.split('/')
    return len(parts) >= 2 and parts[0] in categories and all(part not in ('', '.', '..') for part in parts)


def read_private_bytes(value: str, limit: int) -> bytes:
    """Ограниченное чтение только собственного storage без выдачи подписанной ссылки."""
    if not isinstance(value, str) or not value or any(c in value for c in ('%', '\\', '#', '?')) or limit <= 0:
        raise ValueError('invalid_private_ref')
    parsed = _split_supabase_ref(value)
    if parsed:
        if not (SUPABASE_URL and SUPABASE_KEY):
            raise RuntimeError('private_storage_not_configured')
        bucket, key = parsed
        parts = key.split('/')
        if any(p in ('', '.', '..') for p in parts):
            raise ValueError('invalid_private_ref')
        data = bytearray()
        with httpx.stream('GET', f'{SUPABASE_URL}/storage/v1/object/{bucket}/{key}',
                          headers={'Authorization': f'Bearer {SUPABASE_KEY}'}, timeout=30.0) as response:
            response.raise_for_status()
            for chunk in response.iter_bytes(chunk_size=65536):
                if len(data) + len(chunk) > limit:
                    raise PrivateFileTooLargeError('private_file_too_large')
                data.extend(chunk)
        return bytes(data)
    path = value.split('?', 1)[0]
    if S3_BUCKET:
        prefix = f'https://{S3_BUCKET}.s3.{S3_REGION}.amazonaws.com/'
        if path.startswith(prefix) and is_owned_storage_ref(value):
            import boto3
            obj = boto3.client('s3', region_name=S3_REGION).get_object(Bucket=S3_BUCKET, Key=path[len(prefix):])
            body = obj['Body']
            try:
                if obj.get('ContentLength', 0) > limit:
                    raise PrivateFileTooLargeError('private_file_too_large')
                data = body.read(limit + 1)
            finally:
                body.close()
            if len(data) > limit:
                raise PrivateFileTooLargeError('private_file_too_large')
            return data
    for prefix in (LOCAL_PUBLIC_BASE.rstrip('/'), '/security/storage', '/storage'):
        if prefix and path.startswith(prefix + '/'):
            key = path[len(prefix) + 1:]
            if any(p in ('', '.', '..') for p in key.split('/')):
                raise ValueError('invalid_private_ref')
            root = LOCAL_ROOT.resolve()
            target = (root / key).resolve()
            try:
                target.relative_to(root)
            except ValueError as exc:
                raise ValueError('invalid_private_ref') from exc
            with target.open('rb') as f:
                data = f.read(limit + 1)
            if len(data) > limit:
                raise PrivateFileTooLargeError('private_file_too_large')
            return data
    raise ValueError('invalid_private_ref')


def create_signed_url(value: Optional[str], ttl: int = 3600) -> Optional[str]:
    parsed = _split_supabase_ref(value)
    if not parsed:
        return value
    if not (SUPABASE_URL and SUPABASE_KEY):
        raise RuntimeError("Supabase Storage is not configured")
    bucket, key = parsed
    ttl_seconds = max(60, min(int(ttl), 7 * 24 * 60 * 60))
    cache_key = (SUPABASE_URL, SUPABASE_KEY, bucket, key, ttl_seconds)
    # Одновременный poll двух участников не дублирует запрос подписи.
    with _SIGNED_URL_LOCKS[hash(cache_key) % len(_SIGNED_URL_LOCKS)]:
        started = time.monotonic()
        with _SIGNED_URL_CACHE_LOCK:
            cached = _SIGNED_URL_CACHE.get(cache_key)
            if cached and cached[0] > started:
                _SIGNED_URL_CACHE.move_to_end(cache_key)
                return cached[1]
            _SIGNED_URL_CACHE.pop(cache_key, None)
        signed = _request_signed_url(bucket, key, ttl_seconds)
        reusable_until = started + min(300, ttl_seconds - 30)
        with _SIGNED_URL_CACHE_LOCK:
            _SIGNED_URL_CACHE[cache_key] = (reusable_until, signed)
            while len(_SIGNED_URL_CACHE) > _SIGNED_URL_CACHE_LIMIT:
                _SIGNED_URL_CACHE.popitem(last=False)
        return signed


def _request_signed_url(bucket: str, key: str, ttl_seconds: int) -> str:
    r = httpx.post(
        f"{SUPABASE_URL}/storage/v1/object/sign/{bucket}/{key}",
        headers={"Authorization": f"Bearer {SUPABASE_KEY}"},
        json={"expiresIn": ttl_seconds},
        timeout=15.0,
    )
    r.raise_for_status()
    payload = r.json()
    signed = payload.get("signedURL") or payload.get("signedUrl")
    if not signed:
        raise RuntimeError("Supabase did not return a signed object URL")
    return signed if str(signed).startswith("http") else f"{SUPABASE_URL}/storage/v1{signed}"


@contextmanager
def materialize_for_processing(value: Optional[str], suffix: str = ".jpg") -> Iterator[Optional[str]]:
    parsed = _split_supabase_ref(value)
    if not parsed:
        yield get_local_path(value or "")
        return
    if not (SUPABASE_URL and SUPABASE_KEY):
        raise RuntimeError("Supabase Storage is not configured")
    bucket, key = parsed
    r = httpx.get(
        f"{SUPABASE_URL}/storage/v1/object/{bucket}/{key}",
        headers={"Authorization": f"Bearer {SUPABASE_KEY}"},
        timeout=30.0,
    )
    r.raise_for_status()
    fd, path = tempfile.mkstemp(prefix="urtruck-verify-", suffix=suffix)
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(r.content)
        yield path
    finally:
        try:
            os.unlink(path)
        except FileNotFoundError:
            pass


def _save_s3(data: bytes, key: str, content_type: str) -> str:
    try:
        import boto3
    except ImportError:
        raise RuntimeError("boto3 не установлен — добавь в requirements.txt")
    s3 = boto3.client("s3", region_name=S3_REGION)
    s3.put_object(
        Bucket=S3_BUCKET,
        Key=key,
        Body=data,
        ContentType=content_type or "application/octet-stream",
    )
    return f"https://{S3_BUCKET}.s3.{S3_REGION}.amazonaws.com/{key}"


def save_file(
    data: bytes,
    category: str,
    *,
    ext: str = "bin",
    content_type: str = "application/octet-stream",
) -> str:
    """Store arbitrary validated bytes while preserving their real MIME type.

    Callers must validate file content before this function. This service owns
    only durable/private storage and must not silently relabel a PDF as JPEG.
    """
    key = _gen_key(category, ext)
    if PROVIDER == "supabase":
        if not (SUPABASE_URL and SUPABASE_KEY):
            raise StorageSaveError("Supabase Storage is not configured", provider="supabase")
        return _save_supabase(data, key, content_type)
    if PROVIDER == "s3":
        if not S3_BUCKET:
            raise StorageSaveError("S3 Storage is not configured", provider="s3")
        return _save_s3(data, key, content_type)
    if PROVIDER != "local":
        raise StorageSaveError(f"Unsupported storage provider: {PROVIDER}", provider=PROVIDER)
    if _PROD:
        raise StorageSaveError("Local storage is disabled in production", provider="local")
    return _save_local(data, key)


def save_image(data: bytes, category: str, ext: str = "jpg") -> str:
    """Backward-compatible image helper."""
    mime = "image/png" if str(ext).lower().lstrip('.') == "png" else "image/jpeg"
    return save_file(data, category, ext=ext, content_type=mime)


def is_owned_storage_ref(value: Optional[str]) -> bool:
    """True iff `value` has the exact shape a ref THIS service issued would
    have (supabase://<bucket>/<key>, {LOCAL_PUBLIC_BASE}/<key> resolving
    under LOCAL_ROOT, or the S3 https URL this service's own `_save_s3`
    builds) — never true for an arbitrary absolute filesystem path or an
    attacker-chosen http(s) URL.

    Security audit finding (STT-hardening track, P0): `chat.py`'s
    `SendMessageIn.photo_url` is a free-form client-supplied string with no
    server-side validation before being persisted and later handed to
    `materialize_for_processing()` for STT — which, for any value that
    isn't a recognized `supabase://` ref, falls back to treating the raw
    string as a local filesystem path (`get_local_path`'s permissive
    fallback below, kept for legitimate device-local paths in other
    callers). Combined, a client could set `photo_url` to an arbitrary
    absolute path (e.g. "/etc/passwd") or an attacker-controlled URL and
    have the backend read/fetch it — this validator is the gate that
    closes that: callers that accept a client-supplied storage reference
    for content THIS backend must later read (STT, attachment display)
    should reject anything that doesn't pass this check, at write time.
    """
    if not value or not isinstance(value, str):
        return False
    if _split_supabase_ref(value) is not None:
        return True
    if value.startswith(LOCAL_PUBLIC_BASE):
        return get_local_path(value) is not None
    if S3_BUCKET:
        s3_prefix = f"https://{S3_BUCKET}.s3.{S3_REGION}.amazonaws.com/"
        if value.startswith(s3_prefix):
            key = value[len(s3_prefix):]
            return bool(key) and ".." not in key.split("/") and not key.startswith("/")
    return False


def get_local_path(url_or_path: str) -> Optional[str]:
    if not url_or_path:
        return None
    if url_or_path.startswith(LOCAL_PUBLIC_BASE):
        rel = url_or_path[len(LOCAL_PUBLIC_BASE):].lstrip("/")
        root = LOCAL_ROOT.resolve()
        candidate = (root / rel).resolve()
        try:
            candidate.relative_to(root)
        except ValueError:
            return None
        return str(candidate)
    return url_or_path


def info() -> dict:
    return {
        "provider": PROVIDER,
        "local_root": str(LOCAL_ROOT),
        "supabase_configured": bool(SUPABASE_URL and SUPABASE_KEY),
        "s3_configured": bool(S3_BUCKET),
    }
