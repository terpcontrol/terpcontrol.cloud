#!/bin/bash
# Simulate a grow device against a running stack - see "Simulating a device" in
# CLAUDE.md. Resolves where the stack lives from .env and hands over to
# scripts/simulate-device.mjs, which does the MQTT and HTTP talking.
set -e

cd "$(dirname "${BASH_SOURCE[0]}")"
. scripts/compose.sh

if [ ! -f "$ENV_FILE" ]; then
  echo "error: $ENV_FILE not found - see \"Launching the stack locally\" in CLAUDE.md." >&2
  exit 1
fi

if ! command -v node > /dev/null; then
  echo "error: this needs Node 24 on the host." >&2
  exit 1
fi

# The .env values describe the address devices reach the stack at, which on a
# development machine is usually not the loopback address the tool itself needs.
# Override any of these when driving a stack that is not the local one.
export SIM_API_URL="${SIM_API_URL:-http://localhost:${API_PORT_EXTERNAL:-8081}}"
export SIM_MQTT_HOST="${SIM_MQTT_HOST:-localhost}"
export SIM_MQTT_PORT="${SIM_MQTT_PORT:-${MQTT_PORT_EXTERNAL:-1883}}"
export SIM_REGISTRATION_PASSWORD="${SELF_REGISTRATION_PASSWORD}"
export SIM_USER="${AGENT_TESTING_USERNAME:-$ADMINUSER_USERNAME}"
export SIM_USER_PASSWORD="${AGENT_TESTING_PASSWORD:-$ADMINUSER_PASSWORD}"

exec node scripts/simulate-device.mjs "$@"
