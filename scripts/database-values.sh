# shellcheck shell=bash
# Keeps an update from locking an install out of its own databases.
# Meant to be SOURCED after compose.sh.
#
# MongoDB and InfluxDB take their credentials, organisation and bucket only when
# their volume is first set up. Earlier versions of load-env.sh split the env file
# at blanks and dropped quotes and backslashes, so a volume may have been set up
# with less than the line says. Read in full, that line no longer gets in.

# Succeeds when earlier versions could load the env file. Where they could not,
# they exported nothing and compose read the file itself.
env_loaded_before() {
    grep -v '^#' "$ENV_FILE" | grep -v -e CUSTOM_LINKS_HTML -e CUSTOM_SCRIPT_TAG | xargs >/dev/null 2>&1
}

# Prints what compose makes of variable $1 when nothing exports it, or nothing when
# it is too old to say.
value_by_compose() {
    (unset "$1"; terpcontrol_compose config --environment 2>/dev/null || true) | sed -n "s/^$1=//p"
}

# Prints variable $2 of the container of service $1, running or not. Fails without
# a container that has it.
value_in_container() {
    local id line
    id="$(terpcontrol_compose ps -aq "$1" 2>/dev/null | head -n1)" && [ -n "$id" ] || return 1
    line="$(docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$id" | grep "^$2=")" || return 1
    printf '%s\n' "${line#*=}"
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

# Fails when a database that exists was set up with an earlier reading of one of
# the variables named as arguments. The database's container tells what that was;
# where only the volume is left, a line the two read differently counts, unless
# DATABASE_VALUES_CHECKED says it is right. How the value has to be written is said
# on a terminal only: a deploy's log may be public.
terpcontrol_check_database_values() {
    local name service variable volume raw now before held short blank=$' \t\n' failed=''
    [ -f "$ENV_FILE" ] || return 0

    if [ -n "${DOCKER_COMPOSE_NAME:-}" ] && [ -z "${DATABASE_VALUES_CHECKED:-}" ] && ! env_loaded_before && ! database_volume_exists mongodata &&
        (unset COMPOSE_PROJECT_NAME; database_volume_exists mongodata); then
        echo "Error: DOCKER_COMPOSE_NAME in the env file may have had no effect until now, and would start an empty stack beside the one that runs under the folder's name." >&2
        echo "  If this env file belongs to that stack, take the line out. If it is for a new stack, run this again with DATABASE_VALUES_CHECKED=1 in front." >&2
        return 1
    fi

    for name in "$@"; do
        case "$name" in
            MONGODB_ADMINUSERNAME) service=mongodb variable=MONGO_INITDB_ROOT_USERNAME volume=mongodata ;;
            MONGODB_ADMINPASSWORD) service=mongodb variable=MONGO_INITDB_ROOT_PASSWORD volume=mongodata ;;
            MONGODB_DATABASE) service=server variable=DB_DATABASE volume=mongodata ;;
            INFLUXDB_ORG) service=influxdb variable=DOCKER_INFLUXDB_INIT_ORG volume=influxdata ;;
            INFLUXDB_BUCKET) service=influxdb variable=DOCKER_INFLUXDB_INIT_BUCKET volume=influxdata ;;
            INFLUXDB_TOKEN) service=influxdb variable=DOCKER_INFLUXDB_INIT_ADMIN_TOKEN volume=influxdata ;;
        esac
        raw="$(sed -nE "s/^[[:space:]]*(export[[:space:]]+)?$name[[:space:]]*=//p" "$ENV_FILE" | tail -n1 | tr -d '\r')"
        # Every reading of a plain value is the same.
        case "$raw" in *[[:space:]\"\'\\\$]*) ;; *) continue ;; esac
        now="${!name-}"
        if env_loaded_before; then
            before="$(printf 'VALUE=%s\n' "$raw" | xargs)"
            before="${before#VALUE=}"
            before="${before%%[$blank]*}"
        else
            before="$(value_by_compose "$name")"
        fi

        if held="$(value_in_container "$service" "$variable")"; then
            [ "$held" != "$now" ] || continue
            # Neither reading: the line was changed since.
            [ "$held" = "$before" ] || [ "$held" = "$(value_by_compose "$name")" ] || continue
            before="$held"
            echo "Error: $name in the env file was read differently until now, and the existing database was set up with that." >&2
        else
            [ "$before" != "$now" ] && [ -z "${DATABASE_VALUES_CHECKED:-}" ] && database_volume_exists "$volume" || continue
            echo "Error: $name in the env file was read differently until now, and the existing database may have been set up with that." >&2
            [ ! -t 2 ] || echo "  If the line is right as it stands, run this again with DATABASE_VALUES_CHECKED=1 in front." >&2
        fi
        failed=1
        short="${now%%[$blank]*}"
        if [ -t 2 ] && [ "$(printf '%s' "$short" | tr -d "\"'\\\\")" = "$before" ]; then
            echo "  To keep that, write only what stands before the first blank, without quotes and backslashes." >&2
        fi
    done
    [ -n "$failed" ] || return 0
    echo "Nothing was changed. Read on in docs/runbooks/backup-and-restore.md, \"A database value that is read differently\"." >&2
    return 1
}
