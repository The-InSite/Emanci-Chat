#!/bin/sh
# Regenerates every PNG in assets/ with headless Chrome. Needs network once, for the two Google fonts used in the social image.
set -e
cd "$(dirname "$0")/../.."
CHROME="${CHROME:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
tmp="$(mktemp -d)"
shot() { # shot <html> <out> <w> <h> [transparent]
  "$CHROME" --headless --disable-gpu --hide-scrollbars --force-device-scale-factor=1 ${5:+--default-background-color=00000000} \
    --virtual-time-budget=6000 --screenshot="$2" --window-size="$3,$4" "file://$1" >/dev/null 2>&1
}
for spec in "icon:512" "icon:256" "icon:180" "favicon:32" "favicon:16" "icon-avatar:512"; do
  src="${spec%%:*}"; px="${spec##*:}"
  out="assets/${src}-${px}.png"
  printf '<!doctype html><style>html,body{margin:0;background:transparent}img{display:block;width:%spx;height:%spx}</style><img src="file://%s/assets/%s.svg">' "$px" "$px" "$PWD" "$src" > "$tmp/$src-$px.html"
  shot "$tmp/$src-$px.html" "$out" "$px" "$px" transparent
  echo "wrote $out"
done
shot "$PWD/docs/brand/social-preview.html" assets/social-preview.png 1280 640
echo "wrote assets/social-preview.png"
rm -rf "$tmp"
