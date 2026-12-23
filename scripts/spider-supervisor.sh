#!/data/data/com.termux/files/usr/bin/bash

set -u

cd "$HOME/SPIDER-MD" || exit 1
mkdir -p logs runtime || exit 1

exec 9>"runtime/supervisor.lock"

if ! flock -n 9; then
    echo "[SUPERVISOR] Another supervisor is already running."
    exit 1
fi

BOT_LOG="logs/supervisor-bot.log"
SUPERVISOR_LOG="logs/supervisor.log"

child_pid=""
rotator_pid=""
stopping=0

log() {
    printf '[%s] %s\n' \
        "$(date '+%Y-%m-%d %H:%M:%S')" "$1" \
        >> "$SUPERVISOR_LOG"
}

rotate_file() {
    local file="$1"
    local limit="$2"

    if [ -f "$file" ]; then
        local size
        size=$(wc -c < "$file")

        if [ "$size" -ge "$limit" ]; then
            cp -f "$file" "$file.1" && : > "$file"
        fi
    fi
}

rotate_logs() {
    while [ "$stopping" -eq 0 ]; do
        sleep 15

        [ "$stopping" -eq 1 ] && break

        rotate_file "$BOT_LOG" 10485760
        rotate_file "$SUPERVISOR_LOG" 1048576
    done
}

cleanup() {
    stopping=1

    log "Shutdown requested."

    if [ -n "$child_pid" ] && kill -0 "$child_pid" 2>/dev/null; then
        kill -TERM "$child_pid" 2>/dev/null || true
        wait "$child_pid" 2>/dev/null || true
    fi

    child_pid=""

    if [ -n "$rotator_pid" ]; then
        kill "$rotator_pid" 2>/dev/null || true
        wait "$rotator_pid" 2>/dev/null || true
    fi

    termux-wake-unlock >/dev/null 2>&1 || true
    log "Supervisor stopped."
}

trap 'stopping=1' INT TERM

if termux-wake-lock >/dev/null 2>&1; then
    log "Termux wake lock activated."
else
    log "WARNING: Could not activate Termux wake lock."
fi

log "SPIDER-MD supervisor started."

rotate_logs &
rotator_pid=$!

while [ "$stopping" -eq 0 ]; do
    log "Starting SPIDER-MD."

    node src/index.js >> "$BOT_LOG" 2>&1 &
    child_pid=$!

    while :; do
        wait "$child_pid"
        STATUS=$?

        if ! kill -0 "$child_pid" 2>/dev/null; then
            break
        fi

        if [ "$stopping" -eq 1 ]; then
            log "Stopping Node.js gracefully."
            kill -TERM "$child_pid" 2>/dev/null || true
        fi

        sleep 1
    done

    child_pid=""

    if [ "$stopping" -eq 1 ]; then
        break
    fi

    log "Node.js exited with status $STATUS. Restarting in 5 seconds."

    sleep 5
done

cleanup
