#!/bin/bash
set -e

. "$(dirname "${BASH_SOURCE[0]}")/scripts/load-env.sh"
terpcontrol_load_env

# Only one process can read the serial port. While device-console.sh start
# holds it (screen and knob over USB), follow the log it writes instead.
if [ -n "$(docker ps -q -f 'name=^device-console$' 2>/dev/null)" ]; then
  echo "device-console.sh holds the port; following its log" >&2
  exec "$(dirname "${BASH_SOURCE[0]}")/device-console.sh" log -f
fi

docker build -t plantalytix-buildcontainer fw-buildcontainer

# Local, uncommitted USB setup (e.g. a non-default DOCKER_USB_MOUNTS for this host).
INIT_USB_LOCAL="$(dirname "${BASH_SOURCE[0]}")/init-usb.local.sh"
[ -f "$INIT_USB_LOCAL" ] && . "$INIT_USB_LOCAL"

DOCKER_USB_MOUNTS=${DOCKER_USB_MOUNTS:--v /dev/bus/usb:/dev/bus/usb --device /dev/ttyUSB0:/dev/ttyUSB0}

docker run -it --rm \
  --privileged \
  ${DOCKER_USB_MOUNTS} \
  plantalytix-buildcontainer pio device monitor -p /dev/ttyUSB0 -b 115200
