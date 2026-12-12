#!/bin/bash
# Reads the display of the device on this machine's USB serial port and turns
# and presses its knob, without anybody in front of it - the companion of
# log-device.sh, made for scripts and agents: no TTY, plain output.
#
#   ./device-console.sh screen            the screen: its text, then a picture of it
#   ./device-console.sh screen --png      the screen as PNG on stdout (ssh ... > screen.png)
#   ./device-console.sh key l2 p          turn left twice, press, then show the screen
#   ./device-console.sh key --no-screen h hold (long press), no screen
#   ./device-console.sh start             hold the port for good and keep its log in a file,
#                                         so the log runs on while screen and key are used
#   ./device-console.sh log [-f] [-n N]   that log (only while started)
#   ./device-console.sh stop              give the port back
#   ./device-console.sh status            who holds the port
#
# Keys: l = turn left (previous), r = right (next), p = press, h = hold (long press),
# w = wake (wakes a dark display, keeps a lit one lit); a count repeats one: l3.
# A dark display takes its first key only to wake up; every key command starts
# with a w, so the keys given are the keys that act.
#
# Only one process can read a serial port: screen and key open it themselves
# when nothing holds it, go through a running `start` when there is one, and
# refuse when anything else (log-device.sh) has it. While `start` runs,
# log-device.sh follows the log `start` writes, as `log -f` does. Through `start` a command
# takes about a second; on its own it starts a container first, which can take
# far longer on a slow host.
#
# The device needs a development build with the serial console
# (FW_SERIAL_CONSOLE=1 ./build-fw.sh, firmware/src/serialconsole.h); releases
# do not answer and the commands say so. The python side is
# scripts/device-console.py, run in the firmware build container, which brings
# python3 and pyserial. The procedure: docs/knowledge/testing-real-devices-and-data.md.
set -e

cd "$(dirname "${BASH_SOURCE[0]}")"

PORT=${DEVICE_CONSOLE_PORT:-/dev/ttyUSB0}
STATE=${DEVICE_CONSOLE_DIR:-/tmp/device-console}
IMAGE=plantalytix-buildcontainer
NAME=device-console
SOCKET="$STATE/console.sock"
LOG="$STATE/serial.log"

usage() {
  sed -n '2,/^set -e/p' "$0" | sed '$d' | sed 's/^# \{0,1\}//'
  exit "${1:-0}"
}

serving() {
  [ -n "$(docker ps -q -f "name=^${NAME}\$")" ] && [ -S "$SOCKET" ]
}

holders() {
  # fuser prints the pids on stdout and the file name on stderr; it fails when nobody holds the port.
  fuser "$PORT" 2>/dev/null | tr -s ' ' | sed 's/^ //'
}

prepare() {
  docker image inspect "$IMAGE" >/dev/null 2>&1 || docker build -q -t "$IMAGE" fw-buildcontainer >&2
  # Local, uncommitted USB setup, as log-device.sh has it; only needed while the port is missing,
  # and reloading the driver under a process that holds the port would break that process.
  if [ ! -e "$PORT" ] && [ -f init-usb.local.sh ]; then
    . ./init-usb.local.sh >&2
  fi
  [ -e "$PORT" ] || { echo "device-console: no $PORT - is the device plugged in?" >&2; exit 1; }
  mkdir -p "$STATE"
}

console() {
  echo "python3 -u /device-console.py --port $PORT --socket $SOCKET --log $LOG"
}

python_args() {
  echo "-v $STATE:$STATE -v $PWD/scripts/device-console.py:/device-console.py:ro $IMAGE $(console)"
}

refuse_if_held() {
  local pids
  pids=$(holders)
  if [ -n "$pids" ]; then
    echo "device-console: $PORT is held by pid(s) $pids (log-device.sh?); stop that first" >&2
    exit 1
  fi
}

command=${1:-}
[ -n "$command" ] || usage 1
shift

case "$command" in
  screen|key)
    prepare
    if serving; then
      # Into the container start left running: starting a new one can take seconds on a slow host.
      # shellcheck disable=SC2046
      exec docker exec "$NAME" $(console) --via-socket "$command" "$@"
    fi
    refuse_if_held
    # shellcheck disable=SC2046
    exec docker run --rm --device "$PORT:$PORT" $(python_args) "$command" "$@"
    ;;
  start)
    prepare
    if serving; then
      echo "device-console: already holding $PORT" >&2
      exit 0
    fi
    docker rm -f "$NAME" >/dev/null 2>&1 || true
    refuse_if_held
    rm -f "$SOCKET"
    # The log goes to $LOG only, not to docker's log as well.
    # shellcheck disable=SC2046
    docker run -d --name "$NAME" --log-driver none --device "$PORT:$PORT" $(python_args) serve >/dev/null
    for _ in $(seq 1 50); do
      serving && { echo "device-console: holding $PORT, log in $LOG"; exit 0; }
      sleep 0.2
    done
    echo "device-console: serve did not come up" >&2
    docker rm -f "$NAME" >/dev/null 2>&1 || true
    exit 1
    ;;
  stop)
    docker rm -f "$NAME" >/dev/null 2>&1 || true
    rm -f "$SOCKET"
    echo "device-console: $PORT released"
    ;;
  log)
    [ -f "$LOG" ] || { echo "device-console: no log yet - start first" >&2; exit 1; }
    follow=""
    lines=200
    while [ $# -gt 0 ]; do
      case "$1" in
        -f) follow="-F" ;;
        -n) lines=$2; shift ;;
        *) usage 1 ;;
      esac
      shift
    done
    exec tail -n "$lines" $follow "$LOG"
    ;;
  status)
    if serving; then
      echo "held by device-console (start); log in $LOG"
    elif [ -n "$(holders)" ]; then
      echo "held by pid(s) $(holders)"
    else
      echo "free"
    fi
    ;;
  -h|--help|help)
    usage
    ;;
  *)
    usage 1
    ;;
esac
