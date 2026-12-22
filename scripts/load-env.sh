# shellcheck shell=sh
# Central helper for locating and loading the TerpControl environment file.
#
# This file is meant to be SOURCED, not executed:
#
#   . "$(dirname "$0")/scripts/load-env.sh"   # sets $ENV_FILE
#   terpcontrol_load_env                       # exports its variables
#
# Sourcing resolves $ENV_FILE once. Call terpcontrol_load_env when you want the
# variables exported into the current shell; scripts that only need the path
# (e.g. to read/rewrite the file in place) can use $ENV_FILE directly.

# Resolve the env file into $ENV_FILE. Honour $TERPCONTROL_ENV_FILE when it is
# set (the deploy workflow points this at a host-specific file); otherwise fall
# back to ./.env and then ../.env so the scripts work both from the repo root
# and from a subdirectory such as firmware/.
terpcontrol_resolve_env_file() {
    if [ -n "${TERPCONTROL_ENV_FILE:-}" ]; then
        ENV_FILE="$TERPCONTROL_ENV_FILE"
    elif [ -f .env ]; then
        ENV_FILE=".env"
    elif [ -f ../.env ]; then
        ENV_FILE="../.env"
    else
        ENV_FILE=".env"
    fi
}

# Print the value behind a `KEY=` as compose reads it: neither one pair of outer
# quotes nor a ` # comment` belongs to it. Only a `$` or a backslash differs: here
# it stands for itself, in compose only inside single quotes. Fails when a quote
# is not closed on the line.
terpcontrol_env_value() (
    raw="${1#"${1%%[![:space:]]*}"}"
    raw="${raw%"${raw##*[![:space:]]}"}"
    case "$raw" in
        \"* | \'*)
            quote="${raw%"${raw#?}"}"
            raw="${raw#?}"
            behind="${raw#*"$quote"}"
            [ "$behind" != "$raw" ] || return 1
            case "$behind" in
                '' | [[:space:]]*\#*) raw="${raw%%"$quote"*}" ;;
                *"$quote") raw="${raw%"$quote"}" ;;
                *) return 1 ;;
            esac
            ;;
        *)
            raw="${raw%%[[:space:]]\#*}"
            raw="${raw%"${raw##*[![:space:]]}"}"
            ;;
    esac
    printf '%s\n' "$raw"
)

# Export every variable defined in $ENV_FILE, line by line. What is exported here
# wins over the same line read by compose, so CUSTOM_LINKS_HTML and
# CUSTOM_SCRIPT_TAG are left to compose alone: no script needs them, and their
# markup may use escapes that only compose resolves. A line that cannot be read
# stops the script, named by its number only, as its text may be a secret.
terpcontrol_load_env() {
    [ -n "${ENV_FILE:-}" ] || terpcontrol_resolve_env_file
    [ -f "$ENV_FILE" ] || return 0
    _env_number=0
    while IFS= read -r _env_line || [ -n "$_env_line" ]; do
        _env_number=$((_env_number + 1))
        _env_line="${_env_line#"${_env_line%%[![:space:]]*}"}"
        _env_line="${_env_line#export }"
        _env_key="${_env_line%%=*}"
        case "$_env_line" in
            '' | \#* | CUSTOM_LINKS_HTML=* | CUSTOM_SCRIPT_TAG=*) continue ;;
        esac
        case "$_env_key" in
            [!A-Za-z_]* | *[!A-Za-z0-9_]*) _env_key='' ;;
            "$_env_line") continue ;;
            *) _env_value="$(terpcontrol_env_value "${_env_line#*=}")" || _env_key='' ;;
        esac
        if [ -z "$_env_key" ]; then
            echo "Error: line $_env_number of $ENV_FILE is not a KEY=VALUE the scripts can read." >&2
            return 1
        fi
        export "$_env_key=$_env_value"
    done < "$ENV_FILE"
}

terpcontrol_resolve_env_file
