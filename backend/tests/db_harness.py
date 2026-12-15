"""TD-03 (URAP Wave 1A): тестовый harness владеет собственной временной БД.

Проблема, которую закрывает модуль
----------------------------------
Раньше conftest.py и ~45 тестовых файлов делали
``os.environ.setdefault("DB_PATH", "/tmp/...")`` и затем
``Path(DB_PATH).unlink()``. ``setdefault`` уважает уже выставленный снаружи
DB_PATH — значит, если pytest запустить в шелле/сервисе, где DB_PATH указывает
на рабочую базу (например, с подхваченным прод-окружением), тесты удалили бы
именно её.

Модель безопасности (fail-closed)
---------------------------------
* Тестовая БД живёт ТОЛЬКО внутри «собственного корня» — каталога, созданного
  harness'ом (``tempfile.mkdtemp``, права 0700) или тест-раннером, и
  помеченного файлом-маркером со случайным токеном. Корень и токен передаются
  дочерним процессам через ``URTRUCK_TEST_DB_ROOT`` / ``URTRUCK_TEST_DB_TOKEN``.
* Внешний DB_PATH без подтверждённого корня отклоняется ДО любой файловой
  операции (``UnsafeTestDbPath``).
* Удаление (``safe_remove_owned``) разрешено только для обычных файлов внутри
  собственного корня: симлинки, ``..``-обход, каталоги и пути вне корня —
  отказ с исключением, а не тихий пропуск.
* Каталог, созданный самим harness'ом, убирается при выходе процесса — только
  если маркер в нём всё ещё наш. Чужие корни (раннера) не трогаем.

Модуль намеренно не импортирует ничего из backend: его вызывают ДО импорта
config/db, пока ``config.DB_PATH`` ещё не зафиксирован.
"""
from __future__ import annotations

import atexit
import os
import secrets
import shutil
import stat
import tempfile

ROOT_ENV = "URTRUCK_TEST_DB_ROOT"
TOKEN_ENV = "URTRUCK_TEST_DB_TOKEN"
MARKER_NAME = ".urtruck-test-db-root"
DEFAULT_DB_NAME = "urtruck-tests.db"
# Файлы-спутники SQLite, которые удаляются вместе с базой: оставленный -wal от
# удалённой базы SQLite может «доиграть» в новую базу с тем же именем.
SQLITE_SUFFIXES = ("", "-wal", "-shm", "-journal")

_CREATED_ROOTS: set[str] = set()


class UnsafeTestDbPath(RuntimeError):
    """Путь к тестовой БД не принадлежит harness'у — операция запрещена."""


def _real(path: "os.PathLike[str] | str") -> str:
    return os.path.realpath(os.path.abspath(os.fspath(path)))


def is_within(path: "os.PathLike[str] | str", root_real: str) -> bool:
    """True, если реальный путь (после раскрытия симлинков и ``..``) лежит
    строго внутри ``root_real``. Сам корень сюда не входит."""
    candidate = _real(path)
    try:
        common = os.path.commonpath([candidate, root_real])
    except ValueError:  # разные диски в Windows
        return False
    return common == root_real and candidate != root_real


def _verify_root(root: str | None, token: str | None) -> str:
    if not root or not token:
        raise UnsafeTestDbPath(
            f"{ROOT_ENV}/{TOKEN_ENV} не заданы: тестовый корень БД не подтверждён"
        )
    if not os.path.isabs(root):
        raise UnsafeTestDbPath(f"{ROOT_ENV} должен быть абсолютным путём")
    if os.path.islink(root) or not os.path.isdir(root):
        raise UnsafeTestDbPath(f"{ROOT_ENV} не является обычным каталогом")
    marker = os.path.join(root, MARKER_NAME)
    if os.path.islink(marker) or not os.path.isfile(marker):
        raise UnsafeTestDbPath(f"в {ROOT_ENV} нет маркера {MARKER_NAME}")
    with open(marker, "r", encoding="utf-8") as fh:
        stored = fh.read().strip()
    if not secrets.compare_digest(stored.encode("utf-8"), token.encode("utf-8")):
        raise UnsafeTestDbPath(f"маркер {MARKER_NAME} не совпадает с {TOKEN_ENV}")
    return _real(root)


def owned_root() -> str:
    """Реальный путь подтверждённого корня текущего процесса (или исключение)."""
    return _verify_root(os.environ.get(ROOT_ENV), os.environ.get(TOKEN_ENV))


def create_owned_root(prefix: str = "urtruck-tests-") -> tuple[str, str]:
    """Создаёт новый уникальный корень (0700) с маркером. Возвращает (root, token)."""
    root = tempfile.mkdtemp(prefix=prefix)
    os.chmod(root, 0o700)
    token = secrets.token_hex(16)
    fd = os.open(
        os.path.join(root, MARKER_NAME),
        os.O_WRONLY | os.O_CREAT | os.O_EXCL,
        0o600,
    )
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        fh.write(token)
    return root, token


def claim_test_db(db_name: str = DEFAULT_DB_NAME) -> str:
    """Закрепить DB_PATH за harness'ом и вернуть его. Вызывать до импорта config.

    * Корень уже подтверждён (conftest/раннер/родительский процесс) →
      DB_PATH обязан лежать внутри него; если не задан — ``<root>/<db_name>``.
    * Корня нет и DB_PATH задан снаружи → ``UnsafeTestDbPath`` (fail-closed).
    * Корня нет и DB_PATH не задан → создаётся собственный корень.

    Идемпотентно: повторный вызов в том же процессе возвращает тот же путь.
    """
    inherited = os.environ.get("DB_PATH")
    if os.environ.get(ROOT_ENV) or os.environ.get(TOKEN_ENV):
        root_real = owned_root()
        if inherited:
            if not is_within(inherited, root_real):
                raise UnsafeTestDbPath(
                    "DB_PATH указывает за пределы тестового корня — отказ "
                    "до любых файловых операций"
                )
            db_path = inherited
        else:
            db_path = os.path.join(root_real, db_name)
    else:
        if inherited:
            raise UnsafeTestDbPath(
                "DB_PATH задан снаружи, но тестовый корень не подтверждён. "
                "Тесты не используют внешний DB_PATH: снимите переменную "
                "(harness создаст временную БД сам) или запускайте через "
                "scripts/run_backend_tests.sh."
            )
        root, token = create_owned_root()
        os.environ[ROOT_ENV] = root
        os.environ[TOKEN_ENV] = token
        root_real = _real(root)
        _CREATED_ROOTS.add(root_real)
        atexit.register(_cleanup_created_root, root_real, token)
        db_path = os.path.join(root_real, db_name)
    os.environ["DB_PATH"] = db_path
    return db_path


def assert_owned(path: "os.PathLike[str] | str") -> str:
    """Проверить, что путь лежит внутри собственного корня; вернуть его."""
    root_real = owned_root()
    if not is_within(path, root_real):
        raise UnsafeTestDbPath("путь к БД вне тестового корня")
    return os.fspath(path)


def safe_remove_owned(
    path: "os.PathLike[str] | str", *, sqlite_sidecars: bool = True
) -> list[str]:
    """Удалить тестовую БД (и её -wal/-shm/-journal), только если она наша.

    Отказ (исключение) — если корень не подтверждён, путь вне корня, путь или
    спутник является симлинком, либо это не обычный файл. Отсутствующий файл —
    не ошибка. Возвращает список удалённых путей.
    """
    root_real = owned_root()
    base = os.fspath(path)
    if not is_within(base, root_real):
        raise UnsafeTestDbPath("удаление вне тестового корня запрещено")
    suffixes = SQLITE_SUFFIXES if sqlite_sidecars else ("",)
    removed: list[str] = []
    for suffix in suffixes:
        target = base + suffix
        if not os.path.lexists(target):
            continue
        if os.path.islink(target):
            raise UnsafeTestDbPath("симлинк вместо тестовой БД — удаление запрещено")
        if not is_within(target, root_real):
            raise UnsafeTestDbPath("удаление вне тестового корня запрещено")
        mode = os.lstat(target).st_mode
        if not stat.S_ISREG(mode):
            raise UnsafeTestDbPath("тестовая БД не является обычным файлом")
        os.unlink(target)
        removed.append(target)
    return removed


def _cleanup_created_root(root_real: str, token: str) -> None:
    """Удалить корень, созданный ЭТИМ процессом, если маркер всё ещё наш."""
    if root_real not in _CREATED_ROOTS:
        return
    try:
        _verify_root(root_real, token)
    except (UnsafeTestDbPath, OSError):
        return  # маркер подменён/пропал — ничего не трогаем
    if os.path.islink(root_real):
        return
    shutil.rmtree(root_real, ignore_errors=True)
    _CREATED_ROOTS.discard(root_real)
