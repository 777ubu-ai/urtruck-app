"""TD-03 (URAP Wave 1A): регрессионные тесты владения тестовой БД.

Все «боевые» файлы здесь — искусственные sentinel-файлы во временном каталоге
pytest (tmp_path). Реальный путь Production DB не используется ни в одной
файловой операции. Для каждого sentinel проверяется, что файл существует и
его SHA-256 не изменился.

Сценарии (см. URAP Wave 1A, раздел 11.4):
  A — обычный прогон: своя БД в своём корне, cleanup только своего;
  B — внешний DB_PATH на существующий sentinel: отказ до файловых операций;
  C — прод-подобный путь (локальная имитация /home/ubuntu/...);
  D — вводящее в заблуждение имя (*test*) не обходит проверку владения;
  E — symlink-побег (зависит от платформы);
  F — относительный путь и обход через "..";
  G — отсутствующая конфигурация: нет fallback на боевой путь;
  H — параллельные прогоны: разные корни, cleanup не пересекается;
  I — сбой: cleanup не трогает внешние пути, утёкший config.DB_PATH ловится;
  J — существующий harness: conftest закрепил БД в собственном корне.
"""
from __future__ import annotations

import hashlib
import os
import secrets
import shutil
import subprocess
import sys
import textwrap
from pathlib import Path

import pytest

from tests import db_harness as h

BACKEND_DIR = Path(__file__).resolve().parent.parent
REPO_DIR = BACKEND_DIR.parent
HARNESS_KEYS = ("DB_PATH", h.ROOT_ENV, h.TOKEN_ENV)


# ── helpers ──────────────────────────────────────────────────────────────

def _sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def _make_sentinel(path: Path) -> str:
    path.parent.mkdir(parents=True, exist_ok=True)
    # Похоже на SQLite-заголовок, но это просто байты: тест ничего не открывает.
    path.write_bytes(b"SQLite format 3\x00" + secrets.token_bytes(4096))
    return _sha256(path)


def _assert_sentinel_intact(path: Path, digest: str) -> None:
    assert path.exists(), f"sentinel удалён: {path}"
    assert _sha256(path) == digest, f"sentinel изменён: {path}"


def _manual_root(parent: Path, name: str = "owned") -> tuple[Path, str]:
    """Корень с маркером в заданном месте (для сценариев с соседними файлами)."""
    root = parent / name
    root.mkdir()
    token = secrets.token_hex(16)
    (root / h.MARKER_NAME).write_text(token, encoding="utf-8")
    return root, token


def _symlink_or_skip(link: Path, target: Path) -> None:
    try:
        os.symlink(target, link)
    except (OSError, NotImplementedError) as exc:  # Windows без прав на symlink
        pytest.skip(f"symlink недоступен на этой платформе: {exc}")


def _clean_child_env(**extra: str) -> dict[str, str]:
    env = {k: v for k, v in os.environ.items()
           if k not in HARNESS_KEYS and k != "URTRUCK_TEST_HARNESS_OWNS_DB"}
    env["PYTHONPATH"] = os.pathsep.join([str(REPO_DIR), str(BACKEND_DIR)])
    env["URTRUCK_ENV"] = "test"
    env["ENV"] = "test"
    env.update(extra)
    return env


def _run_python(code: str, env: dict[str, str], timeout: int = 60):
    return subprocess.run(
        [sys.executable, "-c", textwrap.dedent(code)],
        cwd=str(BACKEND_DIR), env=env, capture_output=True, text=True,
        timeout=timeout,
    )


def _run_conftest_collect(env: dict[str, str]):
    """Настоящий conftest.py в отдельном процессе (collect-only, 1 файл)."""
    return subprocess.run(
        [sys.executable, "-m", "pytest", "tests/test_td03_db_harness.py",
         "--collect-only", "-q", "-p", "no:cacheprovider"],
        cwd=str(BACKEND_DIR), env=env, capture_output=True, text=True,
        timeout=180,
    )


@pytest.fixture()
def bare_env(monkeypatch):
    """Окружение без закреплённого корня; всё восстанавливается после теста."""
    for key in HARNESS_KEYS:
        monkeypatch.delenv(key, raising=False)
    yield monkeypatch


# ── A: обычный прогон ────────────────────────────────────────────────────

def test_a_normal_run_owns_unique_root_and_cleans_only_own_files(bare_env, tmp_path):
    outside = tmp_path / "outside.db"
    digest = _make_sentinel(outside)

    db = Path(h.claim_test_db())
    root = Path(os.environ[h.ROOT_ENV])
    try:
        assert db.parent == Path(os.path.realpath(root))
        assert (root / h.MARKER_NAME).is_file()
        if os.name == "posix":
            assert (root.stat().st_mode & 0o777) == 0o700
        assert h.claim_test_db() == str(db), "claim должен быть идемпотентным"

        for suffix in ("", "-wal", "-shm"):
            Path(str(db) + suffix).write_bytes(b"x")
        removed = h.safe_remove_owned(db)
        assert sorted(removed) == sorted(str(db) + s for s in ("", "-wal", "-shm"))
        assert h.safe_remove_owned(db) == [], "повторное удаление — не ошибка"
    finally:
        h._cleanup_created_root(os.path.realpath(root), os.environ[h.TOKEN_ENV])
    assert not root.exists(), "свой корень убирается"
    _assert_sentinel_intact(outside, digest)


# ── B: внешний DB_PATH ───────────────────────────────────────────────────

def test_b_external_db_path_rejected_before_file_ops(bare_env, tmp_path):
    sentinel = tmp_path / "prod-like" / "security.db"
    digest = _make_sentinel(sentinel)
    bare_env.setenv("DB_PATH", str(sentinel))

    with pytest.raises(h.UnsafeTestDbPath):
        h.claim_test_db()
    with pytest.raises(h.UnsafeTestDbPath):
        h.safe_remove_owned(sentinel)
    assert h.ROOT_ENV not in os.environ, "при отказе корень не создаётся"
    _assert_sentinel_intact(sentinel, digest)


def test_b_real_conftest_refuses_external_db_path_in_subprocess(tmp_path):
    sentinel = tmp_path / "prod-like" / "security.db"
    digest = _make_sentinel(sentinel)
    for suffix in ("-wal", "-shm"):
        _make_sentinel(Path(str(sentinel) + suffix))
    side = {s: _sha256(Path(str(sentinel) + s)) for s in ("-wal", "-shm")}

    result = _run_conftest_collect(_clean_child_env(DB_PATH=str(sentinel)))

    assert result.returncode != 0, result.stdout[-2000:]
    assert "UnsafeTestDbPath" in (result.stdout + result.stderr)
    _assert_sentinel_intact(sentinel, digest)
    for suffix, d in side.items():
        _assert_sentinel_intact(Path(str(sentinel) + suffix), d)


@pytest.mark.skipif(shutil.which("bash") is None, reason="нужен bash")
def test_b_runner_script_rejects_external_db_path(tmp_path):
    sentinel = tmp_path / "security.db"
    digest = _make_sentinel(sentinel)
    env = _clean_child_env(DB_PATH=str(sentinel))
    result = subprocess.run(
        ["bash", str(REPO_DIR / "scripts" / "run_backend_tests.sh"), "--collect-only"],
        cwd=str(REPO_DIR), env=env, capture_output=True, text=True, timeout=120,
    )
    assert result.returncode == 2, (result.stdout[-1000:], result.stderr[-1000:])
    assert "TD-03" in result.stderr
    _assert_sentinel_intact(sentinel, digest)


# ── C: прод-подобный путь ────────────────────────────────────────────────

def test_c_production_like_path_is_never_accepted(bare_env, tmp_path):
    # Локальная имитация структуры боевого сервера — внутри tmp_path.
    prod_like = tmp_path / "home" / "ubuntu" / "urtruck" / "runtime" / "security.db"
    digest = _make_sentinel(prod_like)
    bare_env.setenv("URTRUCK_ENV", "test")
    bare_env.setenv("DB_PATH", str(prod_like))
    with pytest.raises(h.UnsafeTestDbPath):
        h.claim_test_db()

    # Даже при подтверждённом корне путь вне него не принимается.
    root, token = _manual_root(tmp_path)
    bare_env.setenv(h.ROOT_ENV, str(root))
    bare_env.setenv(h.TOKEN_ENV, token)
    with pytest.raises(h.UnsafeTestDbPath):
        h.claim_test_db()
    with pytest.raises(h.UnsafeTestDbPath):
        h.safe_remove_owned(prod_like)
    _assert_sentinel_intact(prod_like, digest)


# ── D: вводящее в заблуждение имя ────────────────────────────────────────

@pytest.mark.parametrize("rel", [
    "tmp/urtruck_tests_badge_suite.db",
    "test/test_test.db",
    "pytest-of-ci/urtruck-tests.db",
])
def test_d_misleading_test_name_does_not_bypass_ownership(bare_env, tmp_path, rel):
    fake = tmp_path / rel
    digest = _make_sentinel(fake)
    bare_env.setenv("URTRUCK_ENV", "test")
    bare_env.setenv("DB_PATH", str(fake))
    with pytest.raises(h.UnsafeTestDbPath):
        h.claim_test_db()

    root, token = _manual_root(tmp_path)
    bare_env.setenv(h.ROOT_ENV, str(root))
    bare_env.setenv(h.TOKEN_ENV, token)
    with pytest.raises(h.UnsafeTestDbPath):
        h.safe_remove_owned(fake)
    _assert_sentinel_intact(fake, digest)


def test_d_root_without_matching_token_is_not_trusted(bare_env, tmp_path):
    root, _token = _manual_root(tmp_path)
    inside = root / "urtruck-tests.db"
    digest = _make_sentinel(inside)
    bare_env.setenv(h.ROOT_ENV, str(root))
    bare_env.setenv(h.TOKEN_ENV, "0" * 32)  # чужой/подобранный токен
    with pytest.raises(h.UnsafeTestDbPath):
        h.claim_test_db()
    with pytest.raises(h.UnsafeTestDbPath):
        h.safe_remove_owned(inside)
    (root / h.MARKER_NAME).unlink()  # корень без маркера
    bare_env.setenv(h.TOKEN_ENV, _token)
    with pytest.raises(h.UnsafeTestDbPath):
        h.safe_remove_owned(inside)
    _assert_sentinel_intact(inside, digest)


# ── E: symlink ───────────────────────────────────────────────────────────

def test_e_symlink_db_inside_root_pointing_outside_is_refused(bare_env, tmp_path):
    sentinel = tmp_path / "external" / "security.db"
    digest = _make_sentinel(sentinel)
    root, token = _manual_root(tmp_path)
    link = root / "urtruck-tests.db"
    _symlink_or_skip(link, sentinel)
    bare_env.setenv(h.ROOT_ENV, str(root))
    bare_env.setenv(h.TOKEN_ENV, token)

    bare_env.setenv("DB_PATH", str(link))
    with pytest.raises(h.UnsafeTestDbPath):
        h.claim_test_db()          # realpath уходит за пределы корня
    with pytest.raises(h.UnsafeTestDbPath):
        h.safe_remove_owned(link)
    assert link.is_symlink(), "сама ссылка тоже не удаляется молча"
    _assert_sentinel_intact(sentinel, digest)


def test_e_symlinked_sidecar_is_refused(bare_env, tmp_path):
    sentinel = tmp_path / "external" / "security.db-wal"
    digest = _make_sentinel(sentinel)
    root, token = _manual_root(tmp_path)
    db = root / "urtruck-tests.db"
    db.write_bytes(b"own")
    _symlink_or_skip(Path(str(db) + "-wal"), sentinel)
    bare_env.setenv(h.ROOT_ENV, str(root))
    bare_env.setenv(h.TOKEN_ENV, token)
    with pytest.raises(h.UnsafeTestDbPath):
        h.safe_remove_owned(db)
    _assert_sentinel_intact(sentinel, digest)


def test_e_symlinked_root_is_refused(bare_env, tmp_path):
    real_root, token = _manual_root(tmp_path, "real-root")
    inside = real_root / "urtruck-tests.db"
    digest = _make_sentinel(inside)
    link_root = tmp_path / "link-root"
    _symlink_or_skip(link_root, real_root)
    bare_env.setenv(h.ROOT_ENV, str(link_root))
    bare_env.setenv(h.TOKEN_ENV, token)
    with pytest.raises(h.UnsafeTestDbPath):
        h.claim_test_db()
    with pytest.raises(h.UnsafeTestDbPath):
        h.safe_remove_owned(link_root / "urtruck-tests.db")
    _assert_sentinel_intact(inside, digest)


# ── F: относительный путь / traversal ────────────────────────────────────

def test_f_traversal_and_relative_paths_cannot_escape_root(bare_env, tmp_path):
    sentinel = tmp_path / "sentinel.db"
    digest = _make_sentinel(sentinel)
    root, token = _manual_root(tmp_path)
    bare_env.setenv(h.ROOT_ENV, str(root))
    bare_env.setenv(h.TOKEN_ENV, token)

    escape = str(root) + os.sep + ".." + os.sep + "sentinel.db"
    for bad in (escape, os.path.join(str(root), "sub", "..", "..", "sentinel.db")):
        bare_env.setenv("DB_PATH", bad)
        with pytest.raises(h.UnsafeTestDbPath):
            h.claim_test_db()
        with pytest.raises(h.UnsafeTestDbPath):
            h.safe_remove_owned(bad)

    bare_env.chdir(tmp_path)  # относительный путь разрешается от cwd — вне корня
    bare_env.setenv("DB_PATH", "sentinel.db")
    with pytest.raises(h.UnsafeTestDbPath):
        h.claim_test_db()
    with pytest.raises(h.UnsafeTestDbPath):
        h.safe_remove_owned("sentinel.db")
    with pytest.raises(h.UnsafeTestDbPath):
        h.safe_remove_owned(root)  # сам корень — не файл БД
    bare_env.setenv(h.ROOT_ENV, os.path.relpath(root))  # относительный корень
    with pytest.raises(h.UnsafeTestDbPath):
        h.owned_root()
    _assert_sentinel_intact(sentinel, digest)


def test_f_directory_at_db_path_is_not_removed(bare_env, tmp_path):
    root, token = _manual_root(tmp_path)
    bare_env.setenv(h.ROOT_ENV, str(root))
    bare_env.setenv(h.TOKEN_ENV, token)
    as_dir = root / "urtruck-tests.db"
    as_dir.mkdir()
    (as_dir / "keep").write_text("x")
    with pytest.raises(h.UnsafeTestDbPath):
        h.safe_remove_owned(as_dir)
    assert (as_dir / "keep").exists()


# ── G: отсутствующая конфигурация ────────────────────────────────────────

def test_g_missing_config_creates_own_db_and_never_uses_production_default(tmp_path):
    code = """
        import json, os
        from tests.db_harness import claim_test_db
        db = claim_test_db()
        import config
        print(json.dumps({"db": db, "config": config.DB_PATH,
                          "root": os.environ["URTRUCK_TEST_DB_ROOT"]}))
    """
    env = _clean_child_env()
    result = _run_python(code, env)
    assert result.returncode == 0, result.stderr[-2000:]
    import json
    data = json.loads(result.stdout.strip().splitlines()[-1])
    assert data["config"] == data["db"]
    assert "/home/ubuntu" not in data["config"].replace("\\", "/")
    assert Path(data["db"]).parent == Path(os.path.realpath(data["root"]))
    assert not Path(data["root"]).exists(), "собственный корень удалён при выходе"


def test_g_partial_harness_env_is_rejected(bare_env, tmp_path):
    root, _ = _manual_root(tmp_path)
    bare_env.setenv(h.ROOT_ENV, str(root))  # токен не задан
    with pytest.raises(h.UnsafeTestDbPath):
        h.claim_test_db()
    bare_env.delenv(h.ROOT_ENV)
    bare_env.setenv(h.TOKEN_ENV, "abc")      # корень не задан
    with pytest.raises(h.UnsafeTestDbPath):
        h.claim_test_db()


# ── H: параллельные прогоны ──────────────────────────────────────────────

def test_h_parallel_runs_get_distinct_roots_and_isolated_cleanup(bare_env, tmp_path):
    other_root, other_token = _manual_root(tmp_path, "other-run")
    other_db = other_root / "urtruck-tests.db"
    digest = _make_sentinel(other_db)

    code = """
        import os, sys
        from tests.db_harness import claim_test_db
        db = claim_test_db()
        open(db, "wb").write(b"own")
        print(os.environ["URTRUCK_TEST_DB_ROOT"])
    """
    env = _clean_child_env()
    procs = [subprocess.Popen([sys.executable, "-c", textwrap.dedent(code)],
                              cwd=str(BACKEND_DIR), env=env, text=True,
                              stdout=subprocess.PIPE, stderr=subprocess.PIPE)
             for _ in range(2)]
    roots = []
    for p in procs:
        out, err = p.communicate(timeout=60)
        assert p.returncode == 0, err[-2000:]
        roots.append(out.strip().splitlines()[-1])
    assert roots[0] != roots[1]
    assert not any(Path(r).exists() for r in roots)

    # Изнутри «своего» корня чужой прогон недоступен для удаления.
    mine, my_token = _manual_root(tmp_path, "this-run")
    bare_env.setenv(h.ROOT_ENV, str(mine))
    bare_env.setenv(h.TOKEN_ENV, my_token)
    with pytest.raises(h.UnsafeTestDbPath):
        h.safe_remove_owned(other_db)
    h._cleanup_created_root(os.path.realpath(other_root), other_token)  # не создан нами
    _assert_sentinel_intact(other_db, digest)


# ── I: сбой и утечка конфигурации ────────────────────────────────────────

def test_i_crash_after_claim_cleans_only_own_root(tmp_path):
    sentinel = tmp_path / "security.db"
    digest = _make_sentinel(sentinel)
    code = f"""
        import os
        from tests.db_harness import claim_test_db
        db = claim_test_db()
        open(db, "wb").write(b"own")
        print(os.environ["URTRUCK_TEST_DB_ROOT"], flush=True)
        raise RuntimeError("симуляция падения инициализации")
    """
    result = _run_python(code, _clean_child_env())
    assert result.returncode != 0
    root = result.stdout.strip().splitlines()[-1]
    assert not Path(root).exists()
    _assert_sentinel_intact(sentinel, digest)


def test_i_cleanup_skips_root_with_tampered_marker(bare_env, tmp_path):
    db = Path(h.claim_test_db())
    root = os.path.realpath(os.environ[h.ROOT_ENV])
    token = os.environ[h.TOKEN_ENV]
    (Path(root) / h.MARKER_NAME).write_text("подменён", encoding="utf-8")
    db.write_bytes(b"keep")
    h._cleanup_created_root(root, token)
    assert db.exists(), "при подменённом маркере cleanup ничего не удаляет"
    # уборка за собой в тесте: восстановить маркер и удалить свой корень
    (Path(root) / h.MARKER_NAME).write_text(token, encoding="utf-8")
    h._cleanup_created_root(root, token)
    assert not Path(root).exists()


def test_i_leaked_config_db_path_stops_schema_rebuild(monkeypatch, tmp_path):
    """Тест, «забывший» вернуть config.DB_PATH, не должен привести к записи
    схемы в чужую БД на следующем rebuild — conftest останавливается раньше."""
    import config
    from tests import conftest

    sentinel = tmp_path / "home" / "ubuntu" / "urtruck" / "runtime" / "security.db"
    digest = _make_sentinel(sentinel)
    monkeypatch.setattr(config, "DB_PATH", str(sentinel))
    with pytest.raises(pytest.fail.Exception, match="TD-03"):
        conftest._rebuild_all_schemas()
    _assert_sentinel_intact(sentinel, digest)
    assert not Path(str(sentinel) + "-wal").exists()


# ── J: существующий harness ──────────────────────────────────────────────

def test_j_session_harness_owns_configured_db():
    import config

    root = h.owned_root()
    assert h.is_within(config.DB_PATH, root)
    assert os.environ.get("URTRUCK_TEST_HARNESS_OWNS_DB") == "1"
