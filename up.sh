#!/bin/bash
# Pulls, builds and starts the stack - the whole of it, or only the services
# named as arguments (`./up.sh server webapp`).
#
# Containers are recreated even when compose sees no reason to. Compose keeps a
# container whose image id and configuration hash are unchanged, so a service
# that reads a mounted config file, a container that has been sitting in a bad
# state for a week, or one built from an image tag compose already knows,
# survives an update that was supposed to replace it. Forcing the recreate is
# what makes "it was deployed" and "it is running the new code" the same thing.
#
# A failing pull stops the script rather than falling back to the images that
# happen to be on the host: an update that could not fetch what it is supposed to
# run has not run it.
set -e

cd "$(dirname "${BASH_SOURCE[0]}")"
. scripts/compose.sh
. scripts/database-values.sh

case " $* " in
    '  ' | *' server '* | *' mongodb '* | *' influxdb '*)
        terpcontrol_check_database_values MONGODB_ADMINUSERNAME MONGODB_ADMINPASSWORD MONGODB_DATABASE \
            INFLUXDB_ORG INFLUXDB_BUCKET INFLUXDB_TOKEN
        ;;
esac
terpcontrol_compose pull "$@"
# A MongoDB image the data is not ready for refuses to start, so the data has to
# be upgraded before the container is recreated rather than discovered after.
if [ $# -eq 0 ] || [[ " $* " == *" mongodb "* ]]; then
    . scripts/mongodb.sh
    mongodb_check
fi
# The web app names the commit it is built from, and its image has no .git to
# read it from. A deploy without a checkout sets APP_COMMIT itself.
export APP_COMMIT="${APP_COMMIT:-$(git rev-parse HEAD 2>/dev/null || true)}"
terpcontrol_compose build "$@"
terpcontrol_compose up -d --force-recreate --remove-orphans "$@"
