# shellcheck shell=bash
# Keeps an update from locking an install out of its own databases.
# Meant to be SOURCED after compose.sh.
#
# MongoDB and InfluxDB take their users, passwords, organisation, bucket and
# token only when their volume is first set up. Earlier versions of load-env.sh
# split the env file at blanks and dropped quotes and backslashes, so the volume
# may have been set up with less than the line in the env file says. Now that the
# line is read in full, the server would no longer get in.

# Prints what earlier versions made of the text behind `KEY=` of variable $1: what
# xargs left of it, up to the first blank. When xargs could not read the file,
# nothing was exported and compose read the line itself.
database_value_before() {
    local value blank=$' \t\n'
    if grep -v '^#' "$ENV_FILE" | grep -v -e CUSTOM_LINKS_HTML -e CUSTOM_SCRIPT_TAG | xargs >/dev/null 2>&1; then
        value="$(printf 'VALUE=%s\n' "$2" | xargs)"
        value="${value#VALUE=}"
        printf '%s\n' "${value%%[$blank]*}"
    else
        database_value_by_compose "$1"
    fi
}

# Prints what compose makes of variable $1 when nothing exports it, or nothing when
# it is too old to say.
database_value_by_compose() {
    (unset "$1"; terpcontrol_compose config --environment 2>/dev/null || true) | sed -n "s/^$1=//p"
}

# Prints variable $2 of the container of service $1, running or not. Fails without
# a container.
database_value_in_container() {
    local id
    id="$(terpcontrol_compose ps -aq "$1" 2>/dev/null | head -n1)" && [ -n "$id" ] || return 1
    docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$id" | sed -n "s/^$2=//p"
}

# Succeeds when the volume that docker-compose.yaml calls $1 exists.
database_volume_exists() {
    local name
    name="$(terpcontrol_compose config 2>/dev/null | awk -v volume="  $1:" '
        /^[^ ]/ { volumes = ($0 == "volumes:") }
        /^  [^ ]/ { here = (volumes && $0 == volume) }
        here && $1 == "name:" { print $2 }')"
    [ -n "$name" ] && docker volume inspect "$name" >/dev/null 2>&1
}

# Prints how to write a line so that value $1 comes out where $2 comes out now.
database_value_advice() {
    local how=' without the quotes around the value'
    [ -n "$1" ] || { echo ' with nothing behind the ='; return; }
    case "$2" in *[$' \t']*) how="$how, only up to its first blank" ;; esac
    case "$1" in *[\"\']*) ;; *) case "$2" in *[\"\']*) how="$how, without the quotes inside it" ;; esac ;; esac
    case "$1" in *\\*) ;; *) case "$2" in *\\*) how="$how, without its backslashes" ;; esac ;; esac
    echo "$how"
}

# Fails, naming the variable but never its value, when a database that exists was
# set up with an earlier reading of a line. The container tells what that was; is
# there only the volume, every line the two read differently counts.
terpcontrol_check_database_values() {
    local row name service variable volume database raw now before held was failed=''
    [ -z "${DATABASE_VALUES_CHECKED:-}" ] && [ -f "$ENV_FILE" ] || return 0
    for row in \
        MONGODB_ADMINUSERNAME:mongodb:MONGO_INITDB_ROOT_USERNAME:mongodata:MongoDB \
        MONGODB_ADMINPASSWORD:mongodb:MONGO_INITDB_ROOT_PASSWORD:mongodata:MongoDB \
        MONGODB_DATABASE:server:DB_DATABASE:mongodata:MongoDB \
        INFLUXDB_USERNAME:influxdb:DOCKER_INFLUXDB_INIT_USERNAME:influxdata:InfluxDB \
        INFLUXDB_PASSWORD:influxdb:DOCKER_INFLUXDB_INIT_PASSWORD:influxdata:InfluxDB \
        INFLUXDB_ORG:influxdb:DOCKER_INFLUXDB_INIT_ORG:influxdata:InfluxDB \
        INFLUXDB_BUCKET:influxdb:DOCKER_INFLUXDB_INIT_BUCKET:influxdata:InfluxDB \
        INFLUXDB_TOKEN:influxdb:DOCKER_INFLUXDB_INIT_ADMIN_TOKEN:influxdata:InfluxDB; do
        IFS=: read -r name service variable volume database <<< "$row"
        raw="$(sed -nE "s/^[[:space:]]*(export[[:space:]]+)?$name[[:space:]]*=//p" "$ENV_FILE" | tail -n1)"
        # Every reading of a plain value is the same.
        case "$raw" in *[[:space:]\"\'\\\$]*) ;; *) continue ;; esac
        now="${!name-}"
        before="$(database_value_before "$name" "$raw")"
        if held="$(database_value_in_container "$service" "$variable")"; then
            [ "$held" != "$now" ] || continue
            [ "$held" = "$before" ] || before="$(database_value_by_compose "$name")"
            # Neither reading: the line was changed since.
            [ "$held" = "$before" ] || continue
            was='was set up'
        else
            [ "$before" != "$now" ] && database_volume_exists "$volume" || continue
            was='may have been set up'
        fi
        failed=1
        echo "Error: $name in $ENV_FILE is read differently than by earlier versions of these scripts," >&2
        echo "and the $database data that exists here $was with the earlier reading." >&2
        if [ "$before" = "$(database_value_by_compose "$name")" ]; then
            echo "  To keep that, write what docker compose made of it - its \$NAME replaced, its \\ escapes resolved - in single quotes." >&2
        else
            echo "  To keep that, write the line$(database_value_advice "$before" "$now")." >&2
        fi
    done
    [ -n "$failed" ] || return 0
    echo "Nothing was changed. If $ENV_FILE is right as it stands, run this again with DATABASE_VALUES_CHECKED=1 in front." >&2
    return 1
}
