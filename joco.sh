#!/usr/bin/env bash
set -u

ROOT="$(cd "$(dirname "$0")" && pwd)"
PORT=8000
UVICORN="$ROOT/venv/bin/uvicorn"
LOG_DIR="$ROOT/logs"
WEDGE_DIR="$ROOT/wedges"
UVICORN_LOG="$LOG_DIR/uvicorn.log"
WATCH_LOG="$LOG_DIR/watchdog.log"
WATCH_PIDFILE="$LOG_DIR/watchdog.pid"
WATCH_MARKER="$LOG_DIR/watchdog.run"
BACKEND_SCREEN="joco"
WATCH_SCREEN="joco-watch"

EXTRA_ENV=""
RELOAD_ARGS="--reload --reload-dir app"

mkdir -p "$LOG_DIR" "$WEDGE_DIR"

port_pids() {
  lsof -ti tcp:"$PORT" -sTCP:LISTEN 2>/dev/null
}

is_healthy() {
  curl -fsS -m 5 "http://127.0.0.1:$PORT/healthz" >/dev/null 2>&1
}

is_ready() {
  curl -fsS -m 5 "http://127.0.0.1:$PORT/readyz" >/dev/null 2>&1
}

start_backend() {
  mkdir -p "$LOG_DIR"
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] starting backend" >> "$WATCH_LOG"
  screen -dmS "$BACKEND_SCREEN" bash -c \
    "cd '$ROOT' && $EXTRA_ENV exec '$UVICORN' app.main:app --host 0.0.0.0 --port $PORT $RELOAD_ARGS >> '$UVICORN_LOG' 2>&1"
}

start_watchdog() {
  touch "$WATCH_MARKER"
  screen -dmS "$WATCH_SCREEN" bash -c "exec '$ROOT/joco.sh' _watch"
}

stop_screens() {
  screen -S "$WATCH_SCREEN" -X quit >/dev/null 2>&1 || true
  screen -S "$BACKEND_SCREEN" -X quit >/dev/null 2>&1 || true
}

terminate_pids() {
  local pids="$1"
  [ -z "$pids" ] && return 0
  echo "$pids" | xargs kill -TERM 2>/dev/null || true
  local i alive
  for i in $(seq 1 12); do
    alive=""
    for p in $pids; do
      kill -0 "$p" 2>/dev/null && alive="$alive $p"
    done
    [ -z "$alive" ] && return 0
    sleep 0.5
  done
  echo "$alive" | xargs kill -9 2>/dev/null || true
}

orphan_app_pids() {
  ps -Ao pid=,ppid=,command= 2>/dev/null | awk '$2==1 && /multiprocessing/ {print $1}'
}

kill_holders() {
  local pids
  pids="$(port_pids)"
  pids="$pids $(pgrep -f 'uvicorn app.main' 2>/dev/null | tr '\n' ' ')"
  pids="$pids $(orphan_app_pids | tr '\n' ' ')"
  pids="$(echo $pids | tr ' ' '\n' | grep -E '^[0-9]+$' | sort -u | tr '\n' ' ')"
  terminate_pids "$pids"
  pkill -f 'uvicorn app.main' 2>/dev/null || true
  for p in $(orphan_app_pids); do kill -9 "$p" 2>/dev/null || true; done
}

capture_diag() {
  local stamp f pids
  stamp="$(date '+%Y%m%d-%H%M%S')"
  f="$WEDGE_DIR/wedge-$stamp.log"
  {
    echo "=== wedge captured $stamp ==="
    echo "--- port holders ---"
    lsof -iTCP:"$PORT" -sTCP:LISTEN 2>/dev/null
    pids="$(port_pids)"
    for p in $pids; do
      echo "--- sample $p ---"
      sample "$p" 2 -file "$WEDGE_DIR/sample-$p-$stamp.txt" >/dev/null 2>&1 || true
    done
    echo "--- process family ---"
    ps -Ao pid,ppid,etime,command | grep -E 'uvicorn app.main|joco.sh' | grep -v grep
    echo "--- uvicorn.log tail ---"
    tail -n 40 "$UVICORN_LOG" 2>/dev/null
    echo "--- watchdog.log tail ---"
    tail -n 20 "$WATCH_LOG" 2>/dev/null
  } >> "$f" 2>&1
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] diagnostics written: $f" >> "$WATCH_LOG"
}

restart_backend() {
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] restarting backend" >> "$WATCH_LOG"
  screen -S "$BACKEND_SCREEN" -X quit >/dev/null 2>&1 || true
  sleep 1
  kill_holders
  sleep 1
  start_backend
}

watch_loop() {
  echo $$ > "$WATCH_PIDFILE"
  local fails=0
  while true; do
    if [ ! -f "$WATCH_MARKER" ]; then
      echo "[$(date '+%Y-%m-%d %H:%M:%S')] stop requested — watchdog exiting" >> "$WATCH_LOG"
      rm -f "$WATCH_PIDFILE"
      exit 0
    fi
    if is_healthy && is_ready; then
      fails=0
    else
      fails=$((fails + 1))
      echo "[$(date '+%Y-%m-%d %H:%M:%S')] probe failed ($fails/3)" >> "$WATCH_LOG"
      if [ "$fails" -ge 3 ]; then
        capture_diag
        restart_backend
        fails=0
      fi
    fi
    sleep 30
  done
}

cmd_start() {
  if [ -n "$(port_pids)" ]; then
    if is_healthy; then
      echo "Backend already running (PID $(port_pids | tr '\n' ' ')) — refusing to start a second instance."
      echo "Use ./joco.sh stop first."
      exit 1
    fi
    echo "Port $PORT is held but the backend is unresponsive (wedged). Reclaiming it..."
    capture_diag
    kill_holders
    sleep 2
  fi
  local strays
  strays="$(pgrep -f 'uvicorn app.main' 2>/dev/null | tr '\n' ' ')$(orphan_app_pids | tr '\n' ' ')"
  if [ -n "$strays" ]; then
    echo "Removing stray backend instance(s): $strays"
    kill_holders
    sleep 1
  fi
  stop_screens
  pkill -f 'joco.sh _watch' 2>/dev/null || true
  rm -f "$WATCH_PIDFILE"
  start_backend
  start_watchdog
  sleep 3
  local n
  n="$(port_pids | wc -l | tr -d ' ')"
  if [ "$n" -eq 0 ]; then
    echo "ERROR: backend did not bind port $PORT. Check $UVICORN_LOG"
    exit 1
  fi
  echo "Backend starting (screen: $BACKEND_SCREEN), watchdog running (screen: $WATCH_SCREEN)."
  echo "Logs: $UVICORN_LOG"
  echo "Stop with: ./joco.sh stop"
}

cmd_demo() {
  local gz="$ROOT/demo/joco_demo.db.gz" db="$ROOT/demo/joco_demo.db"
  if [ ! -f "$gz" ]; then
    echo "Missing demo snapshot: $gz"
    exit 1
  fi
  if [ ! -f "$db" ]; then
    echo "Seeding demo database from $(basename "$gz")…"
    gunzip -c "$gz" > "$db"
  fi
  if [ -n "$(port_pids)" ]; then
    if is_healthy; then
      echo "Backend already running — stop it first with ./joco.sh stop."
      exit 1
    fi
    kill_holders
    sleep 1
  fi
  stop_screens
  pkill -f 'joco.sh _watch' 2>/dev/null || true
  rm -f "$WATCH_PIDFILE"
  EXTRA_ENV="DATABASE_URL='sqlite+aiosqlite:///./demo/joco_demo.db' LEGACY_SYNC_ENABLED=false"
  RELOAD_ARGS=""
  start_backend
  sleep 3
  if [ "$(port_pids | wc -l | tr -d ' ')" -eq 0 ]; then
    echo "ERROR: demo backend did not bind port $PORT. Check $UVICORN_LOG"
    exit 1
  fi
  echo "JOCO OS running in DEMO mode on http://localhost:$PORT"
  echo "  data: demo/joco_demo.db (anonymized snapshot + synthetic recent history)"
  echo "  legacy sync: OFF — no credentials needed"
  echo "Stop with: ./joco.sh stop"
}

cmd_stop() {
  rm -f "$WATCH_MARKER"
  stop_screens
  if [ -f "$WATCH_PIDFILE" ]; then
    terminate_pids "$(cat "$WATCH_PIDFILE")"
  fi
  pkill -f 'joco.sh _watch' 2>/dev/null || true
  rm -f "$WATCH_PIDFILE"
  kill_holders
  sleep 2
  if [ -n "$(port_pids)" ]; then
    echo "Warning: port $PORT still held by: $(port_pids | tr '\n' ' ')"
  else
    echo "Backend stopped. Port $PORT is free."
  fi
  local leftovers
  leftovers="$(pgrep -f 'uvicorn app.main' 2>/dev/null | tr '\n' ' ')$(orphan_app_pids | tr '\n' ' ')"
  if [ -n "$leftovers" ]; then
    echo "Warning: leftover backend process(es) still alive: $leftovers"
  fi
}

screen_present() {
  screen -ls 2>/dev/null | grep -qE "\.${BACKEND_SCREEN}[[:space:]]"
}

verdict_line() {
  local pid
  pid="$(port_pids | head -n1 | tr -d '\n')"
  if is_healthy && is_ready; then
    printf '\033[32m● BACKEND ACTIVE\033[0m (health OK, ready OK, pid %s, screen %s)\n' \
      "${pid:-?}" "$(screen_present && echo "$BACKEND_SCREEN" || echo missing)"
  elif [ -n "$(port_pids)" ]; then
    printf '\033[33m◐ BACKEND UNRESPONSIVE\033[0m (port %s held but health/ready not answering)\n' "$PORT"
  else
    printf '\033[31m✗ BACKEND DOWN\033[0m (port %s free, screen %s)\n' \
      "$PORT" "$(screen_present && echo "$BACKEND_SCREEN" || echo missing)"
  fi
}

cmd_status() {
  echo "=== port $PORT ==="
  lsof -iTCP:"$PORT" -sTCP:LISTEN 2>/dev/null || echo "free"
  echo "=== healthz ==="
  curl -s -m 5 "http://127.0.0.1:$PORT/healthz" || echo "unreachable"
  echo
  echo "=== readyz ==="
  curl -s -m 5 "http://127.0.0.1:$PORT/readyz" || echo "unreachable"
  echo
  echo "=== screens ==="
  screen -ls 2>/dev/null | grep -E "joco" || echo "none"
  echo "=== watchdog.log (last 5) ==="
  tail -n 5 "$WATCH_LOG" 2>/dev/null || echo "no log yet"
  echo "=== verdict ==="
  verdict_line
}

cmd_logs_follow() {
  local stay=0
  case "${1:-}" in --stay) stay=1 ;; esac
  echo "Following $UVICORN_LOG — heartbeat every 15s. Ctrl+C exits (backend keeps running)."
  tail -n 20 -F "$UVICORN_LOG" 2>/dev/null &
  local tpid=$! spid down=0
  trap 'kill "$tpid" 2>/dev/null; exit 0' INT TERM
  while true; do
    echo
    printf '[%s] ' "$(date '+%H:%M:%S')"
    verdict_line
    if is_healthy && is_ready; then
      down=0
    else
      down=$((down + 1))
      if [ "$stay" -eq 0 ] && [ "$down" -ge 2 ]; then
        echo "Backend is down — no syncer running. Follower exiting (use './joco.sh logs -f --stay' to keep watching)."
        kill "$tpid" 2>/dev/null
        exit 0
      fi
    fi
    sleep 15 &
    spid=$!
    wait "$spid" 2>/dev/null
  done
}

cmd_logs() {
  case "${1:-}" in
    -f|--follow) cmd_logs_follow "${2:-}"; return ;;
  esac
  echo "=== $UVICORN_LOG (last 40) ==="
  tail -n 40 "$UVICORN_LOG" 2>/dev/null || echo "no log yet"
  echo
  echo "=== $WATCH_LOG (last 20) ==="
  tail -n 20 "$WATCH_LOG" 2>/dev/null || echo "no log yet"
}

case "${1:-}" in
  start) cmd_start ;;
  demo) cmd_demo ;;
  stop) cmd_stop ;;
  status) cmd_status ;;
  logs) cmd_logs "${2:-}" "${3:-}" ;;
  _watch) watch_loop ;;
  *)
    echo "Usage: ./joco.sh {start|demo|stop|status|logs} [options]"
    echo "  start         — start backend + watchdog"
    echo "  demo          — run against the bundled anonymized demo dataset (sync OFF)"
    echo "  stop          — stop backend + watchdog (frees port $PORT)"
    echo "  status        — show port, health, ready, screens + verdict"
    echo "  logs          — tail uvicorn + watchdog logs"
    echo "  logs -f       — follow uvicorn log with a live ACTIVE/DOWN heartbeat (15s; exits when backend is down, add --stay to keep watching)"
    exit 1
    ;;
esac
