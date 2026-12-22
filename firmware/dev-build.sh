#!/bin/bash
set -e

export BUILD_TYPE=${1}

if [ -z "$FW_VERSION_ID" ]; then
  export FW_VERSION_ID=$(fgcli.py "create-fw" "${BUILD_TYPE}" "${FW_UPLOAD_VERSION:-0.0.0}")
fi

export PLATFORMIO_BUILD_FLAGS="-DDEVELOPMENT_BUILD"

# FW_SERIAL_CONSOLE=1 compiles in the serial console (firmware/src/serialconsole.h): reading the display and turning
# the knob over USB for device-console.sh. Development builds only; releases leave it out, so it costs the release
# image nothing.
if [ "$FW_SERIAL_CONSOLE" = "1" ]; then
  PLATFORMIO_BUILD_FLAGS="$PLATFORMIO_BUILD_FLAGS -DSERIAL_CONSOLE"
fi

export MQTT_HOST=${FG_MQTT_HOST}
export MQTT_PORT=${FG_MQTT_PORT}
export API_URL=${FG_API_URL}

# Generate src/mqtt_ca.gen.h. Always writing the file (even when MQTTS is not
# configured) keeps fridgecloud.cpp's #include unconditional and avoids stale
# state on rebuilds. The CA PEM is embedded as a C++ raw string literal so the
# newlines in the cert don't need escaping.
CA_GEN_HEADER="src/mqtt_ca.gen.h"
if [ -n "$FG_MQTT_CA_PEM_B64" ]; then
  CA_PEM=$(printf '%s' "$FG_MQTT_CA_PEM_B64" | base64 -d)
  # A raw string literal in a normal declaration can span multiple physical
  # lines; the same payload inside a #define is harder to make portable across
  # preprocessors, so we use a plain `static const char[]` here. Only
  # fridgecloud.cpp includes this header so the per-TU copy is irrelevant.
  cat > "$CA_GEN_HEADER" <<EOF
#pragma once
#define MQTT_TLS_DEFAULT 1
static const char MQTT_CA_CERT_PEM[] = R"PEM(
${CA_PEM}
)PEM";
EOF
else
  cat > "$CA_GEN_HEADER" <<'EOF'
#pragma once
#define MQTT_TLS_DEFAULT 0
static const char MQTT_CA_CERT_PEM[] = "";
EOF
fi

# Generate src/ca_bundle.gen.h: the public root CAs (Mozilla's list, as certifi
# ships it in this container) in ESP-IDF's bundle format, which a device checks
# an https:// server against - its own and any server it is moved to. Built
# afresh each time, so the list is as new as the build container.
BUNDLE_DIR=$(mktemp -d)
(cd "$BUNDLE_DIR" && PYTHONWARNINGS=ignore python3 /root/esp-idf/components/mbedtls/esp_crt_bundle/gen_crt_bundle.py --quiet \
  --input "$(python3 -c 'import certifi; print(certifi.where())')")
python3 - "$BUNDLE_DIR/x509_crt_bundle" > src/ca_bundle.gen.h <<'EOF'
import sys
data = open(sys.argv[1], 'rb').read()
print('#pragma once\n#include <stdint.h>\nstatic const uint8_t CA_BUNDLE[] = {')
for i in range(0, len(data), 20):
    print('  ' + ','.join(str(b) for b in data[i:i + 20]) + ',')
print('};')
EOF
rm -rf "$BUNDLE_DIR"

if [ -z "$FW_VERSION_ID" ]
then
  echo "failed to get version id";
  exit 1;
fi

# Everything pio says goes to a log: what it fetched, the platform, every
# package and library with the version it resolved, and each file it compiled.
# Several libraries float on `^` and one is a git branch, so those versions are
# what tells a build broken upstream from one broken here, and a failed build
# prints the whole log. A green one prints only what the compiler wrote to
# stderr - its warnings - and the line further down. The libraries are fetched
# first, on their own, because a fetch inside `pio run` writes git's progress
# to stderr as well.
BUILD_LOG=$(mktemp)
COMPILER_LOG=$(mktemp)
set -o pipefail
if ! pio pkg install -e "${BUILD_TYPE}" >"$BUILD_LOG" 2>&1 \
  || ! { pio run -e "${BUILD_TYPE}" 2>&1 1>&3 | tee -a "$BUILD_LOG" >"$COMPILER_LOG"; } 3>>"$BUILD_LOG"; then
  cat "$BUILD_LOG" >&2
  exit 1
fi
cat "$COMPILER_LOG" >&2

FIRMWARE_BIN=".pio/build/${BUILD_TYPE}/firmware.bin"
MAX_OTA_FIRMWARE_BINARY_BYTES=$((2 * 1024 * 1024))

if [ ! -f "$FIRMWARE_BIN" ]; then
  echo "firmware binary not found: ${FIRMWARE_BIN}" >&2
  exit 1
fi

FIRMWARE_SIZE=$(wc -c < "$FIRMWARE_BIN" | tr -d ' ')
if [ "$FIRMWARE_SIZE" -gt "$MAX_OTA_FIRMWARE_BINARY_BYTES" ]; then
  echo "firmware binary is ${FIRMWARE_SIZE} bytes, exceeding the ${MAX_OTA_FIRMWARE_BINARY_BYTES} byte OTA partition limit" >&2
  exit 1
fi

if ! grep -a -F -q "$FW_VERSION_ID" "$FIRMWARE_BIN"; then
  echo "firmware id ${FW_VERSION_ID} was not found in ${FIRMWARE_BIN}" >&2
  exit 1
fi

echo "${BUILD_TYPE}: firmware ${FW_VERSION_ID}, ${FIRMWARE_SIZE} bytes ($((FIRMWARE_SIZE * 100 / MAX_OTA_FIRMWARE_BINARY_BYTES))% of the OTA partition)"

if [ -z "$FW_NO_UPLOAD" ]; then
  fgcli.py upload-fw "${FW_VERSION_ID}" firmware.bin .pio/build/${BUILD_TYPE}/firmware.bin
  fgcli.py upload-fw "${FW_VERSION_ID}" bootloader.bin .pio/build/${BUILD_TYPE}/bootloader.bin
  fgcli.py upload-fw "${FW_VERSION_ID}" partitions.bin .pio/build/${BUILD_TYPE}/partitions.bin
  fgcli.py upload-fw "${FW_VERSION_ID}" boot_app0.bin ~/.platformio/packages/framework-arduinoespressif32/tools/partitions/boot_app0.bin

  # The release's change notes for this device type (scripts/changelog.mjs), before any channel hands the build out.
  if [ -n "$FW_NOTES_B64" ]; then
    fgcli.py set-notes "${FW_VERSION_ID}" "${BUILD_TYPE}"
  fi

  # An upload on its own reaches no device. Putting the build on the alpha
  # channel hands it to the devices that follow that channel, leaving beta and
  # stable where they are.
  if [ -n "$FW_SET_ALPHA" ]; then
    fgcli.py rollout-alpha "${FW_VERSION_ID}" "${BUILD_TYPE}"
  fi

  if [ -z "$FW_UPLOAD_VERSION" ]; then
    fgcli.py rollout-id ${FW_VERSION_ID} ${BUILD_TYPE}
  fi
fi
