#!/usr/bin/env bash
set -euo pipefail

: "${SERVER_HOST:?}" "${SERVER_USER:?}" "${SERVER_SSH_KEY:?}" "${SERVER_SSH_KNOWN_HOSTS:?}" "${QA2_API_URL:?}" "${QA_SOURCE_SHA:?}" "${GITHUB_RUN_ID:?}"
test "$QA2_API_URL" = "https://qa2.urtruck.kz"
[[ "$QA_SOURCE_SHA" =~ ^[0-9a-f]{40}$ && "$GITHUB_RUN_ID" =~ ^[0-9]+$ ]]
run_attempt="${GITHUB_RUN_ATTEMPT:-1}"
[[ "$run_attempt" =~ ^[0-9]+$ ]]

bundle_dir="$(mktemp -d)"
trap 'rm -rf "$bundle_dir"' EXIT
paths=(
  backend/scheduler/jobs.py
  backend/services/external_freight_classifier.py
  backend/services/external_freight_count_snapshots.py
  backend/services/external_freight_import_adapter.py
  backend/services/external_freight_queue_bridge.py
  backend/services/external_freight_parser.py
  backend/services/external_freight_retention.py
  backend/database/external_freight_dal.py
  backend/api/external_freight.py
  ops/telegram-feed/health.py
  ops/telegram-feed/urtruck-qa2-feed-health.service
  ops/telegram-feed/urtruck-qa2-feed-health.timer
)
for path in "${paths[@]}"; do install -D -m 0644 "$path" "$bundle_dir/$path"; done
(
  cd "$bundle_dir"
  shasum -a 256 "${paths[@]}" > SHA256SUMS
  printf '%s\n' "$QA_SOURCE_SHA" > SOURCE_SHA
  tar -czf "$bundle_dir/feed-candidate.tar.gz" "${paths[@]}" SHA256SUMS SOURCE_SHA
)
bundle_sha="$(shasum -a 256 "$bundle_dir/feed-candidate.tar.gz" | awk '{print $1}')"
known_hosts="$bundle_dir/known_hosts"
key_file="$bundle_dir/deploy_key"
printf '%s\n' "$SERVER_SSH_KNOWN_HOSTS" > "$known_hosts"
printf '%s\n' "$SERVER_SSH_KEY" > "$key_file"
chmod 600 "$known_hosts" "$key_file"
ssh_opts=(-i "$key_file" -o IdentitiesOnly=yes -o BatchMode=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile="$known_hosts" -o ServerAliveInterval=30 -o ServerAliveCountMax=10)
remote_tar="/tmp/urtruck-feed-candidate-${GITHUB_RUN_ID}-${run_attempt}.tar.gz"
scp "${ssh_opts[@]}" "$bundle_dir/feed-candidate.tar.gz" "$SERVER_USER@$SERVER_HOST:$remote_tar"
ssh "${ssh_opts[@]}" "$SERVER_USER@$SERVER_HOST" bash -s -- "$GITHUB_RUN_ID" "$run_attempt" "$QA_SOURCE_SHA" "$bundle_sha" "$remote_tar" <<'REMOTE'
set -euo pipefail
run_id="$1"; run_attempt="$2"; source_sha="$3"; bundle_sha="$4"; archive="$5"
qa=/home/ubuntu/urtruck-qa2
source_db=/home/ubuntu/urtruck-telegram-feed/state/feed.sqlite3
deploy_id="$run_id-$run_attempt"
stage="$qa/.feed-candidate-$deploy_id"
backup="$qa/backups/feed-candidate-$deploy_id"
lock="$qa/.feed-candidate-deploy.lock"
code_paths=(backend/scheduler/jobs.py backend/services/external_freight_classifier.py
  backend/services/external_freight_count_snapshots.py
  backend/services/external_freight_import_adapter.py backend/services/external_freight_queue_bridge.py
  backend/services/external_freight_parser.py backend/services/external_freight_retention.py backend/database/external_freight_dal.py
  backend/api/external_freight.py ops/telegram-feed/health.py)
health_units=(urtruck-qa2-feed-health.service urtruck-qa2-feed-health.timer)
bridge_units=(urtruck-qa2-feed-bridge.service urtruck-qa2-owned-feed-bridge.service)
bridge_timers=(urtruck-qa2-feed-bridge.timer urtruck-qa2-owned-feed-bridge.timer)
[[ "$run_id" =~ ^[0-9]+$ && "$run_attempt" =~ ^[0-9]+$ && "$source_sha" =~ ^[0-9a-f]{40}$ && "$bundle_sha" =~ ^[0-9a-f]{64}$ ]]
test "$archive" = "/tmp/urtruck-feed-candidate-$deploy_id.tar.gz"
test -d "$qa/backend" && test -f "$source_db"
test -r /home/ubuntu/urtruck-telegram-feed/.env
test -f "$qa/external-feed-bridge.env" && test -f "$qa/external-feed-owned.env"
test -f "$qa/external-feed/adapter.sqlite3" && test -f "$qa/external-feed-owned/adapter.sqlite3"
test -f "$qa/runtime/external-freight.sqlite3"
test "$(sha256sum "$archive" | awk '{print $1}')" = "$bundle_sha"
mkdir -p -m 0700 "$qa/backups"
mkdir -m 0700 "$stage" "$backup"
tar -xzf "$archive" -C "$stage"
rm -f -- "$archive"
cd "$stage"
sha256sum -c SHA256SUMS
test "$(cat SOURCE_SHA)" = "$source_sha"
python3 - "$qa/external-feed-bridge.env" "$qa/external-feed-owned.env" <<'PY'
from pathlib import Path
import sys
expected = (
    ('/home/ubuntu/urtruck-qa2/external-feed/adapter.sqlite3', 'incoming'),
    ('/home/ubuntu/urtruck-qa2/external-feed-owned/adapter.sqlite3', 'owned'),
)
for name, (adapter_db, mode) in zip(sys.argv[1:], expected):
    values = {}
    for line in Path(name).read_text().splitlines():
        if '=' in line and not line.lstrip().startswith('#'):
            key, value = line.split('=', 1)
            values[key.strip()] = value.strip().strip('"').strip("'")
    if values.get('EXTERNAL_FREIGHT_API_URL') != 'https://qa2.urtruck.kz':
        raise SystemExit('feed_target_not_qa2')
    if values.get('EXTERNAL_FREIGHT_DEPLOYMENT_TARGET', 'qa2') != 'qa2':
        raise SystemExit('deployment_target_not_qa2')
    if values.get('EXTERNAL_FREIGHT_ADAPTER_DB') != adapter_db:
        raise SystemExit('unexpected_adapter_database')
    if values.get('EXTERNAL_FREIGHT_SOURCE_DB') != '/home/ubuntu/urtruck-telegram-feed/state/feed.sqlite3':
        raise SystemExit('unexpected_source_database')
    if values.get('EXTERNAL_FREIGHT_SOURCE_MODE') != mode:
        raise SystemExit('unexpected_source_mode')
    if values.get('EXTERNAL_FREIGHT_IMPORT_ENABLED', '').lower() not in {'1', 'true', 'yes'}:
        raise SystemExit('feed_import_not_enabled')
PY
units=(urtruck-qa2.service urtruck-qa2-feed-bridge.service urtruck-qa2-owned-feed-bridge.service)
for unit in "${units[@]}"; do systemctl cat "$unit" >/dev/null; done
sudo -n true
api_pid="$(systemctl show urtruck-qa2.service -p MainPID --value)"
[[ "$api_pid" =~ ^[1-9][0-9]*$ ]]
python3 - "$qa" "$api_pid" <<'PY'
from pathlib import Path
import sys
qa = Path(sys.argv[1]).resolve()
env = dict(part.split('=', 1) for part in Path('/proc', sys.argv[2], 'environ').read_bytes().decode().split('\0') if '=' in part)
envfile = qa/'backend/.env'
if envfile.exists():
    for line in envfile.read_text().splitlines():
        if line.strip() and not line.lstrip().startswith('#') and '=' in line:
            key, value = line.split('=', 1)
            env.setdefault(key.strip(), value.strip())
primary = Path(env.get('DB_PATH', '')).expanduser().resolve()
configured = env.get('EXTERNAL_FREIGHT_DB_PATH', '').strip()
external = Path(configured).expanduser().resolve() if configured else primary.with_name('external-freight.sqlite3')
if primary != qa/'runtime/security.db' or external != qa/'runtime/external-freight.sqlite3':
    raise SystemExit('unexpected_qa2_api_database')
PY
exec 9>"$lock"
flock -n 9

# A disconnected runner must not leave a remote installer that later changes QA2.
python3 - "$$" <<'WATCHDOG' &
import os, signal, sys, time
parent = int(sys.argv[1])
while os.getppid() == parent:
    try:
        os.write(1, b'QA2_DEPLOY_HEARTBEAT\n')
    except OSError:
        try:
            with open(f'/proc/{parent}/task/{parent}/children') as f:
                children = [int(value) for value in f.read().split()]
        except (OSError, ValueError):
            children = []
        for pid in [*children, parent]:
            if pid != os.getpid():
                try:
                    os.kill(pid, signal.SIGTERM)
                except ProcessLookupError:
                    pass
        break
    time.sleep(5)
WATCHDOG
watchdog_pid=$!
rollback_armed=0
cleanup() {
  local code=$?
  trap - EXIT TERM HUP
  kill "$watchdog_pid" 2>/dev/null || true
  wait "$watchdog_pid" 2>/dev/null || true
  if test "$code" -ne 0 && test "$rollback_armed" -eq 1; then rollback; fi
  exit "$code"
}
trap cleanup EXIT
trap 'exit 143' TERM HUP

# Code backup and consistent online snapshots; database snapshots are never restored over newer live state.
for path in "${code_paths[@]}"; do
  if test -f "$qa/$path"; then
    install -D -m 0600 "$qa/$path" "$backup/$path"
  else
    case "$path" in
      ops/telegram-feed/health.py) touch "$backup/health-module-was-absent" ;;
      backend/services/external_freight_count_snapshots.py) touch "$backup/count-module-was-absent" ;;
      *) echo "missing_existing_code: $path" >&2; exit 1 ;;
    esac
  fi
done
for unit in "${health_units[@]}"; do
  if test -f "/etc/systemd/system/$unit"; then
    install -D -m 0600 "/etc/systemd/system/$unit" "$backup/$unit"
  fi
done
systemctl is-enabled --quiet urtruck-qa2-feed-health.timer && touch "$backup/health-timer-was-enabled" || true
systemctl is-active --quiet urtruck-qa2-feed-health.timer && touch "$backup/health-timer-was-active" || true
for unit in "${bridge_timers[@]}"; do
  systemctl is-active --quiet "$unit" && touch "$backup/$unit-was-active" || true
done
python3 - "$qa" "$source_db" "$backup" <<'PY'
import sqlite3, sys
from pathlib import Path
qa, source_db, backup = map(Path, sys.argv[1:])
for label, source in (
    ('api-external-freight.sqlite3', qa/'runtime/external-freight.sqlite3'),
    ('incoming-adapter.sqlite3', qa/'external-feed/adapter.sqlite3'),
    ('owned-adapter.sqlite3', qa/'external-feed-owned/adapter.sqlite3'),
    ('source-feed.sqlite3', source_db),
):
    with sqlite3.connect(source.resolve().as_uri()+'?mode=ro', uri=True, timeout=10) as src:
        with sqlite3.connect(backup/label) as dst:
            src.backup(dst)
            if dst.execute('PRAGMA quick_check').fetchone()[0] != 'ok':
                raise SystemExit('sqlite_backup_integrity_failed')
    (backup/label).chmod(0o600)
PY
wait_for_qa2_api() {
  local deadline=$((SECONDS + 600))
  while (( SECONDS < deadline )); do
    if curl -fsS --max-time 3 http://127.0.0.1:8002/health -o /dev/null && \
       curl -fsS --max-time 3 http://127.0.0.1:8002/openapi.json | \
       python3 -c 'import json,sys; paths=json.load(sys.stdin).get("paths",{}); assert "post" in paths.get("/api/v1/external-freight/import", {})'; then
      return 0
    fi
    sleep 2
  done
  echo "qa2_api_readiness_timeout" >&2
  return 1
}
wait_for_oneshot_idle() {
  local unit="$1" attempt state
  for attempt in {1..300}; do
    state="$(systemctl show "$unit" -p ActiveState --value)"
    case "$state" in
      active|activating|reloading) sleep 1 ;;
      *) return 0 ;;
    esac
  done
  echo "qa2_bridge_did_not_quiesce unit=$unit" >&2
  return 1
}
rollback() {
  set +e
  sudo -n systemctl stop urtruck-qa2-feed-health.timer urtruck-qa2-feed-health.service
  sudo -n systemctl stop "${bridge_timers[@]}"
  for path in "${code_paths[@]}"; do
    if test -f "$backup/$path"; then install -D -m 0644 "$backup/$path" "$qa/$path"; fi
  done
  if test -f "$backup/health-module-was-absent"; then
    rm -f -- "$qa/ops/telegram-feed/health.py"
  fi
  if test -f "$backup/count-module-was-absent"; then
    rm -f -- "$qa/backend/services/external_freight_count_snapshots.py"
  fi
  for unit in "${health_units[@]}"; do
    if test -f "$backup/$unit"; then
      sudo -n install -m 0644 "$backup/$unit" "/etc/systemd/system/$unit"
    else
      sudo -n systemctl disable "$unit" 2>/dev/null
      sudo -n rm -f -- "/etc/systemd/system/$unit"
    fi
  done
  sudo -n systemctl daemon-reload
  local api_ready=1
  if test -f "$backup/api-restart-required"; then
    sudo -n systemctl restart urtruck-qa2.service
    if wait_for_qa2_api; then api_ready=1; else api_ready=0; fi
  fi
  if test -f "$backup/health-timer-was-enabled"; then sudo -n systemctl enable urtruck-qa2-feed-health.timer; fi
  if test "$api_ready" -eq 1; then
    if test -f "$backup/health-timer-was-active"; then sudo -n systemctl start urtruck-qa2-feed-health.timer; fi
    for unit in "${bridge_timers[@]}"; do
      if test -f "$backup/$unit-was-active"; then sudo -n systemctl start "$unit"; fi
    done
  else
    echo "rollback_api_not_ready; QA2 timers remain stopped for owner diagnosis" >&2
  fi
}
rollback_armed=1
# A previously installed QA2 timer must not read a half-replaced module.
for unit in urtruck-qa2-feed-health.timer urtruck-qa2-feed-health.service; do
  if systemctl cat "$unit" >/dev/null 2>&1; then sudo -n systemctl stop "$unit"; fi
done
sudo -n systemctl stop "${bridge_timers[@]}"
for unit in "${bridge_units[@]}"; do wait_for_oneshot_idle "$unit"; done
for path in "${code_paths[@]}"; do
  install -D -m 0644 "$stage/$path" "$qa/$path"
done
python3 -m py_compile "${code_paths[@]/#/$qa/}"
mkdir -p -m 0700 "$qa/external-feed-health/state"
for unit in "${health_units[@]}"; do
  sudo -n install -m 0644 "$stage/ops/telegram-feed/$unit" "/etc/systemd/system/$unit"
done
sudo -n systemctl daemon-reload
touch "$backup/api-restart-required"
sudo -n systemctl restart urtruck-qa2.service
wait_for_qa2_api
# Build bounded status indexes before starting the bridge oneshots: first-time
# indexing of a large historical outbox can exceed a unit's startup timeout.
python3 - "$qa/external-feed/adapter.sqlite3" "$qa/external-feed-owned/adapter.sqlite3" <<'PY'
import sqlite3, sys
for path in sys.argv[1:]:
    with sqlite3.connect(path, timeout=30) as db:
        columns = {row[1] for row in db.execute('PRAGMA table_info(selected_outbox)')}
        if not {'quarantined_at', 'active_confirmed_at'} <= columns:
            raise SystemExit('qa2_outbox_status_columns_missing')
        db.execute('CREATE INDEX IF NOT EXISTS ix_selected_outbox_quarantined ON selected_outbox(quarantined_at) WHERE quarantined_at IS NOT NULL')
        db.execute('CREATE INDEX IF NOT EXISTS ix_selected_outbox_confirmed ON selected_outbox(active_confirmed_at) WHERE active_confirmed_at IS NOT NULL')
PY
sudo -n systemctl start urtruck-qa2-feed-bridge.service
sudo -n systemctl start urtruck-qa2-owned-feed-bridge.service
systemctl is-active --quiet urtruck-qa2.service
curl -fsS --max-time 20 http://127.0.0.1:8002/health >/dev/null
# Installed QA2 health reads shared source state; it never replaces shared health/collector code.
python3 "$qa/ops/telegram-feed/health.py" --qa2-only --snapshot-only --source-root /home/ubuntu/urtruck-telegram-feed --qa-root "$qa" > "$backup/post-install-health-snapshot.json"
sudo -n systemctl start urtruck-qa2-feed-health.service
sudo -n systemctl enable --now urtruck-qa2-feed-health.timer
systemctl is-active --quiet urtruck-qa2-feed-health.timer
for unit in "${bridge_timers[@]}"; do
  if test -f "$backup/$unit-was-active"; then sudo -n systemctl start "$unit"; fi
done
for relative in "${code_paths[@]}"; do
  expected="$(awk -v f="$relative" '$2==f {print $1}' "$stage/SHA256SUMS")"
  test -n "$expected" && test "$(sha256sum "$qa/$relative" | awk '{print $1}')" = "$expected"
done
for unit in "${health_units[@]}"; do
  relative="ops/telegram-feed/$unit"
  expected="$(awk -v f="$relative" '$2==f {print $1}' "$stage/SHA256SUMS")"
  test -n "$expected" && test "$(sha256sum "/etc/systemd/system/$unit" | awk '{print $1}')" = "$expected"
done
{
  printf 'source_sha=%s\ninstalled_at_utc=%s\n' "$source_sha" "$(date -u +%FT%TZ)"
  cat "$stage/SHA256SUMS"
} > "$qa/external-feed-component-manifest.tmp"
chmod 0600 "$qa/external-feed-component-manifest.tmp"
mv "$qa/external-feed-component-manifest.tmp" "$qa/external-feed-component-manifest"
echo "QA2_FEED_SOURCE_SHA=$source_sha"
echo "QA2_FEED_BACKUP=$backup"
echo "QA2_FEED_DEPLOY=verified"
REMOTE

echo "QA2_FEED_SOURCE_SHA=$QA_SOURCE_SHA"
