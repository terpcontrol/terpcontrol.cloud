#!/bin/bash
# Presses watch keys in the running Connect IQ simulator, each held 0.3 s, without taking the screen.
#
#   garmin-key.sh <key>...   down, up, start, back, menu (or code:<n>), e.g. garmin-key.sh down start
#   garmin-key.sh --check    whether the helper may post key events (exit 0) or still needs the right (exit 3)
#
# The keys come from garmin-key.app, built from garmin-key.swift into ~/.Garmin/ConnectIQ on first use. It posts
# them straight to the simulator's process, which needs the Accessibility right for that app alone: allow
# "garmin-key" once in System Settings > Privacy & Security > Accessibility. The app is signed ad hoc, so macOS knows
# it by its exact build: it is only rebuilt when garmin-key.swift changes, and a rebuild has to be allowed again.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP="$HOME/.Garmin/ConnectIQ/garmin-key.app"
SOURCE_HASH="$(shasum -a 256 "$HERE/garmin-key.swift" | cut -c1-16)"

if [ "$(cat "$APP/Contents/Resources/source-hash" 2>/dev/null)" != "$SOURCE_HASH" ]; then
    echo "Building $APP (it needs the Accessibility right once more if it was allowed before)..." >&2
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
    codesign --force --sign - "$APP" >/dev/null 2>&1
fi

# Started with open, the app is its own process for macOS, and so asks for the right in its own name. open hands
# neither its output nor its exit code back, so both go through files.
OUT="$(mktemp -d "${TMPDIR:-/tmp}/garmin-key.XXXXXX")"
trap 'rm -rf "$OUT"' EXIT
open -W -n "$APP" --stdout "$OUT/out" --stderr "$OUT/err" --args "$@"
cat "$OUT/out"
! grep -q "not granted" "$OUT/out" || exit 3
if [ -s "$OUT/err" ]; then
    cat "$OUT/err" >&2
    exit 1
fi
