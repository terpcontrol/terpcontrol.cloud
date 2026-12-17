#!/bin/bash
# Presses watch keys in the running Connect IQ simulator, each held 0.3 s, without taking the screen.
#
#   garmin-key.sh <key>...   down, up, start, back, menu (or code:<n>), e.g. garmin-key.sh down start
#   garmin-key.sh --check    whether the helper may post key events (exit 0) or still needs the right (exit 3)
#
# The keys come from garmin-key.app, built from garmin-key.swift into ~/.Garmin/ConnectIQ on first use. It posts
# them straight to the simulator's process, which needs the Accessibility right for that app alone: allow
# "garmin-key" once in System Settings > Privacy & Security > Accessibility. macOS keeps that right for the app's
# signing identity: an ad-hoc signature would be a new identity on every build, so the app is signed with a
# self-signed certificate made for it alone, in a keychain of its own (garmin-key.keychain-db beside the app). Its
# password is no secret - the keychain guards nothing but that certificate - and sits beside it. Delete both files
# and the app to remove all of it; the next build makes a new certificate, which has to be allowed once again.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DIR="$HOME/.Garmin/ConnectIQ"
APP="$DIR/garmin-key.app"
KEYCHAIN="$DIR/garmin-key.keychain-db"
KEYCHAIN_PASSWORD_FILE="$DIR/garmin-key.keychain-password"
IDENTITY="garmin-key local signing"
SOURCE_HASH="$(shasum -a 256 "$HERE/garmin-key.swift" | cut -c1-16)"

# The signing identity, made once. /usr/bin/openssl (LibreSSL) writes a PKCS#12 that `security import` reads.
if [ ! -f "$KEYCHAIN" ]; then
    echo "Making the signing certificate for garmin-key in $KEYCHAIN..." >&2
    mkdir -p "$DIR"
    head -c 24 /dev/urandom | base64 > "$KEYCHAIN_PASSWORD_FILE"
    chmod 600 "$KEYCHAIN_PASSWORD_FILE"
    CERT_DIR="$(mktemp -d "${TMPDIR:-/tmp}/garmin-key-cert.XXXXXX")"
    printf '%s\n' '[req]' 'distinguished_name = dn' 'x509_extensions = ext' 'prompt = no' '[dn]' "CN = $IDENTITY" \
        '[ext]' 'basicConstraints = critical, CA:false' 'keyUsage = critical, digitalSignature' \
        'extendedKeyUsage = critical, codeSigning' > "$CERT_DIR/cert.cnf"
    /usr/bin/openssl req -x509 -newkey rsa:2048 -nodes -days 7300 -config "$CERT_DIR/cert.cnf" \
        -keyout "$CERT_DIR/key.pem" -out "$CERT_DIR/cert.pem" 2>/dev/null
    /usr/bin/openssl pkcs12 -export -inkey "$CERT_DIR/key.pem" -in "$CERT_DIR/cert.pem" -name "$IDENTITY" \
        -passout pass:garmin-key -out "$CERT_DIR/identity.p12"
    security create-keychain -p "$(cat "$KEYCHAIN_PASSWORD_FILE")" "$KEYCHAIN"
    security set-keychain-settings "$KEYCHAIN"
    security import "$CERT_DIR/identity.p12" -k "$KEYCHAIN" -P garmin-key -T /usr/bin/codesign >/dev/null
    security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$(cat "$KEYCHAIN_PASSWORD_FILE")" \
        "$KEYCHAIN" >/dev/null
    rm -rf "$CERT_DIR"
fi

# Rebuilt when its source changes, or when it is not yet signed with that identity.
if [ "$(cat "$APP/Contents/Resources/source-hash" 2>/dev/null)" != "$SOURCE_HASH" ] \
    || ! codesign -dr - "$APP" 2>/dev/null | grep -q "certificate leaf"; then
    echo "Building $APP..." >&2
    rm -rf "$APP"
    mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
    xcrun swiftc -O "$HERE/garmin-key.swift" -o "$APP/Contents/MacOS/garmin-key"
    cat > "$APP/Contents/Info.plist" <<'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>CFBundleIdentifier</key><string>cloud.terpcontrol.garmin-key</string>
    <key>CFBundleName</key><string>garmin-key</string>
    <key>CFBundleExecutable</key><string>garmin-key</string>
    <key>CFBundlePackageType</key><string>APPL</string>
    <key>CFBundleVersion</key><string>1</string>
    <key>LSUIElement</key><true/>
</dict>
</plist>
EOF
    echo "$SOURCE_HASH" > "$APP/Contents/Resources/source-hash"
    security unlock-keychain -p "$(cat "$KEYCHAIN_PASSWORD_FILE")" "$KEYCHAIN"
    codesign --force --keychain "$KEYCHAIN" --sign "$IDENTITY" "$APP"
fi

# Started with open, the app is its own process for macOS, and so asks for the right in its own name. open hands
# neither its output nor its exit code back, so both go through files.
OUT="$(mktemp -d "${TMPDIR:-/tmp}/garmin-key.XXXXXX")"
trap 'rm -rf "$OUT"' EXIT

# The simulator reads keys only while it is the active app, and macOS does not let a background app activate another
# one, so open does it, and gives the app that was in front its focus back afterwards.
SIMULATOR_APP="$(ps -o command= -p "$(pgrep -f ConnectIQ.app/Contents/MacOS/simulator | head -1)" 2>/dev/null \
    | sed -n 's|/Contents/MacOS/simulator.*||p')"
FRONT_APP=""
if [ -n "$SIMULATOR_APP" ] && [ "${1:-}" != --check ]; then
    FRONT_APP="$(lsappinfo info -only bundlepath "$(lsappinfo front)" | sed -n 's/.*bundle path="\(.*\)"/\1/p')"
    open -a "$SIMULATOR_APP"
    sleep 0.5
fi
open -W -n "$APP" --stdout "$OUT/out" --stderr "$OUT/err" --args "$@"
[ -z "$FRONT_APP" ] || [ "$FRONT_APP" = "$SIMULATOR_APP" ] || open -a "$FRONT_APP"
cat "$OUT/out"
! grep -q "not granted" "$OUT/out" || exit 3
if [ -s "$OUT/err" ]; then
    cat "$OUT/err" >&2
    exit 1
fi
