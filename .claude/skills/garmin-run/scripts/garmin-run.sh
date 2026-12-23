#!/bin/bash
# Builds the Garmin app (garmin/) for one watch and starts it in the Connect IQ simulator on this Mac.
#
#   garmin-run.sh [<pr-number>|<branch>] [-d <device>] [--api <url>] [--token <tc_...>|--make-token]
#                 [--user <email>] [--password <pw>] [--test]
#
# Without a source it runs the working tree of this checkout, uncommitted changes included; a PR number runs that
# PR's head, a branch name that branch as origin has it (or the local one). The API defaults to API_URL_EXTERNAL from
# .env and is compiled into the app's settings. The app then signs in as on a watch: it asks for the sign-in, and the
# simulator opens the server's consent page. --token compiles an API token into the settings instead, and
# --make-token makes one for the account (AGENT_TESTING_* from .env, or --user/--password), so the app starts signed
# in.
#
# The first run installs what the simulator needs into ~/.Garmin/ConnectIQ - the SDK release the CI build pins, the
# device definition with its fonts - using the GARMIN_* variables. A worktree whose .env lacks them takes them from
# the .env of the main checkout.
#
# --test runs the unit tests (garmin/test/) in the simulator instead of the app and ends with their result.
#
# Ends in the foreground with the simulator's console (the app's System.println output); Ctrl-C leaves the
# simulator running.
set -euo pipefail

ROOT="$(git -C "$(dirname "${BASH_SOURCE[0]}")" rev-parse --show-toplevel)"
DEVICE=fenix8solar47mm
SOURCE="" API="" USER_EMAIL="" USER_PASSWORD="" TOKEN="" MAKE_TOKEN="" TEST=""

usage() { sed -n '2,21s/^# \{0,1\}//p' "${BASH_SOURCE[0]}"; exit "${1:-0}"; }
fail() { echo "ERROR: $*" >&2; exit 1; }

while [ $# -gt 0 ]; do
    case "$1" in
        -d|--device) DEVICE="$2"; shift 2 ;;
        --api) API="$2"; shift 2 ;;
        --user) USER_EMAIL="$2"; shift 2 ;;
        --password) USER_PASSWORD="$2"; shift 2 ;;
        --token) TOKEN="$2"; shift 2 ;;
        --make-token) MAKE_TOKEN=1; shift ;;
        --test) TEST=1; shift ;;
        -h|--help) usage ;;
        -*) usage 1 ;;
        *) [ -z "$SOURCE" ] || usage 1; SOURCE="$1"; shift ;;
    esac
done

[ "$(uname)" = Darwin ] || fail "the Connect IQ simulator is started as a macOS app; this script runs on a Mac only."

# --- Environment -----------------------------------------------------------------------------------------------
env_value() { [ -f "$2" ] || return 0; sed -n "s/^$1=//p" "$2" | tail -1 | sed 's/^"\(.*\)"$/\1/'; }
MAIN_ENV="$(git -C "$ROOT" worktree list --porcelain | awk 'NR==1 {print $2}')/.env"
for var in GARMIN_USERNAME GARMIN_PASSWORD GARMIN_SDK_AGREEMENT_ACCEPTED GARMIN_SDK_AGREEMENT_HASH \
           GARMIN_DEVELOPER_KEY_B64 API_URL_EXTERNAL AGENT_TESTING_USERNAME AGENT_TESTING_PASSWORD; do
    value="${!var:-$(env_value "$var" "$ROOT/.env")}"
    case "$var" in GARMIN_*) [ -n "$value" ] || value="$(env_value "$var" "$MAIN_ENV")" ;; esac
    export "$var=$value"
done
API="${API:-$API_URL_EXTERNAL}"
USER_EMAIL="${USER_EMAIL:-$AGENT_TESTING_USERNAME}"
USER_PASSWORD="${USER_PASSWORD:-$AGENT_TESTING_PASSWORD}"

# --- Source ----------------------------------------------------------------------------------------------------
WORK="$(mktemp -d "${TMPDIR:-/tmp}/garmin-run.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT
if [ -z "$SOURCE" ]; then
    LABEL="working tree of $(git -C "$ROOT" rev-parse --abbrev-ref HEAD)"
    cp -R "$ROOT/garmin" "$WORK/app"
else
    if [[ "$SOURCE" =~ ^#?[0-9]+$ ]]; then
        SOURCE="${SOURCE#\#}"
        git -C "$ROOT" fetch -q origin "pull/$SOURCE/head" || fail "PR #$SOURCE not found on origin."
        REF=FETCH_HEAD LABEL="PR #$SOURCE"
    elif git -C "$ROOT" fetch -q origin "$SOURCE" 2>/dev/null; then
        REF=FETCH_HEAD LABEL="origin/$SOURCE"
    elif git -C "$ROOT" rev-parse -q --verify "$SOURCE^{commit}" >/dev/null; then
        REF="$SOURCE" LABEL="local $SOURCE"
    else
        fail "'$SOURCE' is neither a PR number nor a branch on origin or here."
    fi
    LABEL="$LABEL at $(git -C "$ROOT" rev-parse --short "$REF")"
    mkdir "$WORK/app"
    git -C "$ROOT" archive "$REF" garmin | tar -x -C "$WORK/app" --strip-components 1
fi
echo "Source: $LABEL"

# --- SDK, device definition and simulator ----------------------------------------------------------------------
# The SDK manager CLI keeps everything in ~/.Garmin/ConnectIQ, the folder build-garmin.sh caches device definitions
# in; monkeyc and the simulator on macOS read ~/Library/Application Support/Garmin/ConnectIQ. A link joins the two
# unless Garmin's own SDK Manager app already set that folder up.
CIQ_HOME="$HOME/.Garmin/ConnectIQ"
MAC_HOME="$HOME/Library/Application Support/Garmin/ConnectIQ"
if [ -d "$MAC_HOME" ] && [ ! -L "$MAC_HOME" ]; then
    CIQ_HOME="$MAC_HOME"
else
    mkdir -p "$CIQ_HOME" "$(dirname "$MAC_HOME")"
    [ -L "$MAC_HOME" ] || ln -s "$CIQ_HOME" "$MAC_HOME"
fi

# Same SDK and SDK manager as the CI build, read from its Dockerfile.
DOCKERFILE="$ROOT/garmin-buildcontainer/Dockerfile"
SDK_VERSION="$(sed -n 's/^ARG CONNECTIQ_SDK=connectiq-sdk-lin-\([0-9.]*\)-.*/\1/p' "$DOCKERFILE")"
MANAGER_VERSION="$(sed -n 's/^ARG SDK_MANAGER_VERSION=//p' "$DOCKERFILE")"
GO_IMAGE="$(sed -n 's/^FROM \(golang:[^ ]*\) AS sdkmanager/\1/p' "$DOCKERFILE")"
SDK_DIR="$(ls -d "$CIQ_HOME"/Sdks/connectiq-sdk-mac-"$SDK_VERSION"-* 2>/dev/null | head -1 || true)"

if [ -z "$SDK_DIR" ] || [ ! -d "$CIQ_HOME/Devices/$DEVICE" ]; then
    [ "$CIQ_HOME" != "$MAC_HOME" ] || fail "SDK $SDK_VERSION or $DEVICE is missing in Garmin's SDK Manager folder; install them with the SDK Manager app."
    [ "${GARMIN_SDK_AGREEMENT_ACCEPTED:-}" = 1 ] || fail \
        "installing the SDK needs the Garmin Connect IQ SDK License Agreement accepted (https://developer.garmin.com/downloads/connect-iq/sdks/agreement.html): set GARMIN_SDK_AGREEMENT_ACCEPTED=1 in .env."

    # Garmin ships its SDK manager as a GUI app only; the community CLI the build container uses is compiled for
    # this Mac from source, in the Go image of that Dockerfile, once per version.
    MANAGER="$CIQ_HOME/bin/connect-iq-sdk-manager-$MANAGER_VERSION"
    if [ ! -x "$MANAGER" ]; then
        echo "Compiling connect-iq-sdk-manager $MANAGER_VERSION for this Mac..."
        mkdir -p "$CIQ_HOME/bin"
        arch="$(uname -m)"; [ "$arch" = x86_64 ] && arch=amd64
        docker run --rm -v "$CIQ_HOME/bin:/out" -e GOOS=darwin -e GOARCH="$arch" -e CGO_ENABLED=0 "$GO_IMAGE" sh -c \
            "go install github.com/lindell/connect-iq-sdk-manager-cli@$MANAGER_VERSION >/tmp/go.log 2>&1 || { cat /tmp/go.log; exit 1; }
             cp /go/bin/darwin_$arch/connect-iq-sdk-manager-cli /out/connect-iq-sdk-manager-$MANAGER_VERSION"
    fi
    accept=(); [ -z "${GARMIN_SDK_AGREEMENT_HASH:-}" ] || accept=(--agreement-hash "$GARMIN_SDK_AGREEMENT_HASH")
    "$MANAGER" agreement accept "${accept[@]+"${accept[@]}"}" >/dev/null
    if [ -n "${GARMIN_USERNAME:-}" ] && [ -n "${GARMIN_PASSWORD:-}" ]; then
        "$MANAGER" login >/dev/null
    elif [ ! -f "$CIQ_HOME/token.json" ]; then
        fail "GARMIN_USERNAME/GARMIN_PASSWORD are not set and there is no cached Garmin login."
    fi
    echo "Installing Connect IQ SDK $SDK_VERSION and $DEVICE..."
    [ -n "$SDK_DIR" ] || "$MANAGER" sdk set "$SDK_VERSION" --log-level error
    "$MANAGER" device download --include-fonts -d "$DEVICE" --log-level error
    SDK_DIR="$(ls -d "$CIQ_HOME"/Sdks/connectiq-sdk-mac-"$SDK_VERSION"-* | head -1)"
fi
BIN="$SDK_DIR/bin"

# --- Build -----------------------------------------------------------------------------------------------------
# The simulator does not check signatures, so without the real key a throwaway one made on first use will do.
KEY="$CIQ_HOME/simulator_key.der"
if [ -n "${GARMIN_DEVELOPER_KEY_B64:-}" ]; then
    KEY="$WORK/developer_key.der"
    echo "$GARMIN_DEVELOPER_KEY_B64" | tr -d '[:space:]' | base64 -d > "$KEY"
elif [ ! -f "$KEY" ]; then
    openssl genrsa 4096 2>/dev/null | openssl pkcs8 -topk8 -outform DER -nocrypt -out "$KEY"
fi

# The account goes in as the settings' defaults, which the app reads until someone edits its settings.
xml_escape() { local s="${1//&/&amp;}"; s="${s//</&lt;}"; printf '%s' "${s//>/&gt;}"; }
set_property() {
    PROP="$1" VALUE="$(xml_escape "$2")" perl -pi -e \
        's{(<property id="\Q$ENV{PROP}\E" type="string">)[^<]*(</property>)}{$1$ENV{VALUE}$2}' \
        "$WORK/app/resources/properties.xml"
}
[ -z "$API" ] || set_property api_base_url_prop "$API"
# The app signs in with an API token (ADR 0008). Without one it asks for the sign-in, which is what a person
# gets on a fresh watch; a token compiled in skips that.
if [ -n "$MAKE_TOKEN" ]; then
    [ -n "$API" ] && [ -n "$USER_EMAIL" ] && [ -n "$USER_PASSWORD" ] || fail "--make-token needs the API and an account (AGENT_TESTING_* in .env, or --user/--password)."
    SESSION="$(jq -n --arg e "$USER_EMAIL" --arg p "$USER_PASSWORD" '{email: $e, password: $p}' \
        | curl -fsS -H 'Content-Type: application/json' --data @- "$API/v1/sessions" | jq -r '.userToken.token // empty')" \
        || fail "could not sign in as $USER_EMAIL at $API."
    [ -n "$SESSION" ] || fail "the sign-in at $API answered without a token."
    TOKEN="$(curl -fsS -H "Authorization: Bearer $SESSION" -H 'Content-Type: application/json' \
        --data '{"name":"Garmin simulator"}' "$API/v1/api-tokens" | jq -r '.token // empty')" \
        || fail "could not make an API token for $USER_EMAIL at $API."
    echo "Made the API token 'Garmin simulator' for $USER_EMAIL; it is revoked on the account's API tokens page."
fi
[ -z "$TOKEN" ] || set_property api_token_prop "$TOKEN"
echo "API: ${API:-the default} - $([ -n "$TOKEN" ] && echo "signed in with an API token" || echo "the app asks for the sign-in")"
# Like a watch, the simulator refuses plain HTTP unless "Use Device HTTPS Requirements" is switched off in its
# Settings menu; the app then shows "Failed authentication (-1001)".
[[ "$API" != http://* ]] || echo "WARNING: $API is plain HTTP; the simulator refuses it (error -1001) unless 'Settings > Use Device HTTPS Requirements' is off."

# A server without the web app's address refuses the sign-in with a 503 that names what is missing.
if [ -z "$TOKEN$TEST" ] && [ -n "$API" ]; then
    SIGN_IN="$API/oauth/authorize?response_type=code&client_id=garmin&redirect_uri=connectiq://oauth&state=abcdefgh12345678"
    if curl -s -m 10 "$SIGN_IN" | grep -q APP_URL_EXTERNAL; then
        echo "WARNING: the server has no APP_URL_EXTERNAL, so signing in will fail with a 503. Add it to the stack's .env with the web app's URL and recreate the server, or use --make-token."
    fi
fi

PRG="$WORK/terp-control.prg"
JUNGLE=monkey.jungle; [ -z "$TEST" ] || { JUNGLE=test.jungle; PRG="$WORK/terp-control-test.prg"; }
echo "Compiling for $DEVICE with SDK $SDK_VERSION..."
(cd "$WORK/app" && "$BIN/monkeyc" -d "$DEVICE" -f "$JUNGLE" -o "$PRG" -y "$KEY" -w ${TEST:+--unit-test} 2>&1) > "$WORK/build.log" \
    || { grep -v '^WARNING' "$WORK/build.log" >&2; fail "build failed"; }
echo "Built, $(grep -c '^WARNING' "$WORK/build.log" || true) warning(s)."

# --- Run -------------------------------------------------------------------------------------------------------
# macOS would put a simulator in the background to sleep, and the next run would wait for it without end.
pgrep -qf ConnectIQ.app/Contents/MacOS/simulator || { echo "Starting the simulator..."; open -a "$BIN/ConnectIQ.app" --args -NSAppSleepDisabled YES; }
# monkeydo talks to the simulator on port 1234, which opens a few seconds after the app starts.
for _ in $(seq 30); do nc -z 127.0.0.1 1234 2>/dev/null && break; sleep 1; done
# The simulator keeps an app's settings and storage between runs, keyed by the .prg's name, and kept settings win
# over the compiled defaults. Clearing them starts the app as freshly installed, on the account given here.
APPS="${TMPDIR:-/tmp}/com.garmin.connectiq/GARMIN/APPS"
rm -f "$APPS/SETTINGS/TERP-CONTROL.SET" "$APPS/DATA/TERP-CONTROL.DAT" "$APPS/DATA/TERP-CONTROL.IDX"
if [ -n "$TEST" ]; then
    # monkeydo's exit code says nothing about the tests, so the result is read from what it printed.
    "$BIN/monkeydo" "$PRG" "$DEVICE" -t 2>&1 | tee "$WORK/test.log" || true
    grep -q '^PASSED' "$WORK/test.log" || fail "the unit tests did not pass."
    exit 0
fi
echo "Running on $DEVICE - the simulator's console follows (Ctrl-C to stop following)."
STATUS=0; "$BIN/monkeydo" "$PRG" "$DEVICE" || STATUS=$?
echo "monkeydo has ended, and the simulator drops the app with it (it shows the Connect IQ triangle): run this script again."
exit "$STATUS"
