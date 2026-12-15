#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR/backend"

export PYTHONPATH="$ROOT_DIR:$ROOT_DIR/backend${PYTHONPATH:+:$PYTHONPATH}"
export APP_ENV="${APP_ENV:-test}"
export URTRUCK_ENV="${URTRUCK_ENV:-test}"
export ENV="${ENV:-test}"
export CGR_IIN_SALT="${CGR_IIN_SALT:-ci-test-salt-not-a-secret}"
PYTHON_BIN="${PYTHON_BIN:-$(command -v python || command -v python3)}"
test -n "$PYTHON_BIN"

# TD-03 (URAP Wave 1A): раннер не принимает внешний DB_PATH и никогда не
# удаляет файлы по унаследованному пути. Раньше здесь было
# `DB_PATH="${DB_PATH:-...}"` + `rm -f "$DB_PATH"` — забытый в шелле
# прод-путь был бы удалён. Теперь каждый прогон получает собственный
# уникальный корень (0700) с маркером-токеном; тестовый harness
# (backend/tests/db_harness.py) проверяет маркер и работает только внутри него.
if [[ -n "${DB_PATH:-}" ]]; then
  echo "run_backend_tests.sh: внешний DB_PATH отклонён (TD-03)." >&2
  echo "Снимите DB_PATH: раннер сам создаёт временную тестовую БД." >&2
  exit 2
fi

TEST_DB_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/urtruck-tests.XXXXXXXX")"
chmod 700 "$TEST_DB_ROOT"
TEST_DB_MARKER="$TEST_DB_ROOT/.urtruck-test-db-root"
TEST_DB_TOKEN="$("$PYTHON_BIN" -c 'import secrets; print(secrets.token_hex(16))')"
(umask 077 && printf '%s' "$TEST_DB_TOKEN" > "$TEST_DB_MARKER")

cleanup_test_db_root() {
  # Удаляем только свой корень: обычный каталог с нашим маркером.
  if [[ -d "$TEST_DB_ROOT" && ! -L "$TEST_DB_ROOT" && -f "$TEST_DB_MARKER" && ! -L "$TEST_DB_MARKER" ]] \
    && [[ "$(cat "$TEST_DB_MARKER")" == "$TEST_DB_TOKEN" ]]; then
    rm -rf -- "$TEST_DB_ROOT"
  fi
}
trap cleanup_test_db_root EXIT

export URTRUCK_TEST_DB_ROOT="$TEST_DB_ROOT"
export URTRUCK_TEST_DB_TOKEN="$TEST_DB_TOKEN"
export DB_PATH="$TEST_DB_ROOT/urtruck-tests.db"

"$PYTHON_BIN" -m compileall -q .
if [[ "${1:-}" == "--isolated" ]]; then
  shift
  count=0
  while IFS= read -r test_file; do
    count=$((count + 1))
    # Каждый модуль — своя БД внутри собственного корня (свежий путь, удалять нечего).
    module_db="$TEST_DB_ROOT/urtruck-tests-${count}.db"
    # GitHub-hosted runners do not guarantee ripgrep is installed.  grep is
    # part of the base POSIX toolchain and is sufficient for this selector.
    if grep -q '^def test_' "$test_file"; then
      DB_PATH="$module_db" URTRUCK_DB_PATH="$module_db" \
        "$PYTHON_BIN" -m pytest "$test_file" "$@"
    else
      DB_PATH="$module_db" URTRUCK_DB_PATH="$module_db" \
        "$PYTHON_BIN" "$test_file"
    fi
  done < <(find tests -type f -name 'test_*.py' | sort)
  test "$count" -gt 0
else
  "$PYTHON_BIN" -m pytest tests "$@"
fi
