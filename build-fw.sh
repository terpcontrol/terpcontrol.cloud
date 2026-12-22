#!/bin/bash
set -e

. "$(dirname "${BASH_SOURCE[0]}")/scripts/load-env.sh"
. "$(dirname "${BASH_SOURCE[0]}")/scripts/quietly.sh"
terpcontrol_load_env

echo "Building the firmware build container..."
if [ -n "$FW_BUILDCONTAINER_CACHE_FROM" ] || [ -n "$FW_BUILDCONTAINER_CACHE_TO" ]; then
  BUILDX_ARGS=""
  [ -n "$FW_BUILDCONTAINER_CACHE_FROM" ] && BUILDX_ARGS="$BUILDX_ARGS --cache-from=$FW_BUILDCONTAINER_CACHE_FROM"
  [ -n "$FW_BUILDCONTAINER_CACHE_TO" ]   && BUILDX_ARGS="$BUILDX_ARGS --cache-to=$FW_BUILDCONTAINER_CACHE_TO"
  quietly docker buildx build $BUILDX_ARGS --load -t plantalytix-buildcontainer fw-buildcontainer
else
  quietly docker build -t plantalytix-buildcontainer fw-buildcontainer
fi

# copy firmware to docker volume (for mac os/windows compatibility)
docker rm -f fw-temp-container 2>/dev/null 1>&2 || true
docker volume rm -f fg2_firmware 2>/dev/null 1>&2 || true
quietly docker run -d --name fw-temp-container -v fg2_firmware:/firmware -e API_URL_EXTERNAL=${API_URL_EXTERNAL} debian sleep 3600
docker cp ./firmware/. fw-temp-container:/firmware
docker exec -i fw-temp-container cp /firmware/src/wifi.cpp /firmware/src/wifi.cpp.tmpl
docker exec -i fw-temp-container sh -c 'perl -p -e '"'"'s/#API_URL_EXTERNAL#/$ENV{API_URL_EXTERNAL}/g'"'"' /firmware/src/wifi.cpp.tmpl > /firmware/src/wifi.cpp'
docker exec -i fw-temp-container rm /firmware/src/wifi.cpp.tmpl
docker rm -f fw-temp-container 2>/dev/null 1>&2 || true

HARDWARES=$@
if [ -z "$HARDWARES" ]; then
  HARDWARES="fridge controller plug fan light"
fi

# When MQTTS is configured in .env, point the firmware at the TLS port and
# pass the CA through so dev-build.sh can bake it into the image. Otherwise
# the firmware keeps building plaintext on MQTT_PORT_EXTERNAL.
if [ -n "$MQTTS_CA_PEM_B64" ]; then
  FW_MQTT_PORT=${MQTTS_PORT_EXTERNAL:-8883}
else
  FW_MQTT_PORT=${MQTT_PORT_EXTERNAL}
fi

# The upload goes to API_URL_EXTERNAL, through any reverse proxy in front of the
# API, as one base64 JSON body per file - more than nginx's default body size
# (see AUTOMATION_TOKEN in .env.sample).
for hardware in $HARDWARES; do
  echo "Building firmware for ${hardware}..."
  docker run -i --rm \
    -v fg2_firmware:/firmware \
    -e FG_AUTOMATION_TOKEN=${AUTOMATION_TOKEN} \
    -e FG_AUTOMATION_URL=${API_URL_EXTERNAL} \
    -e FG_API_URL=${API_URL_EXTERNAL} \
    -e FG_MQTT_HOST=${MQTT_HOST_EXTERNAL} \
    -e FG_MQTT_PORT=${FW_MQTT_PORT} \
    -e FG_MQTT_CA_PEM_B64="${MQTTS_CA_PEM_B64}" \
    -e FW_UPLOAD_VERSION="${FW_UPLOAD_VERSION}" \
    -e FW_NO_UPLOAD=${FW_NO_UPLOAD} \
    -e FW_SET_ALPHA="${FW_SET_ALPHA}" \
    -e FW_NOTES_B64="${FW_NOTES_B64}" \
    -e FW_SERIAL_CONSOLE="${FW_SERIAL_CONSOLE}" \
    -e FW_VERSION_ID=${FW_VERSION_ID} \
    plantalytix-buildcontainer sh -c "cd /firmware; ./dev-build.sh $hardware"
done

docker volume rm -f fg2_firmware 2>/dev/null 1>&2 || true