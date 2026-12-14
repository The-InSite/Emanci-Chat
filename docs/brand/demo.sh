#!/bin/sh
# Rebuilds assets/demo.gif from docs/brand/demo.html (sample data, not a real room). Needs headless Chrome and ffmpeg.
set -e
cd "$(dirname "$0")/../.."
CHROME="${CHROME:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
tmp="$(mktemp -d)"
for f in 0 1 2 3 4 5 6 7; do
  "$CHROME" --headless --disable-gpu --hide-scrollbars --force-device-scale-factor=1 --screenshot="$tmp/f$f.png" --window-size=960,600 "file://$PWD/docs/brand/demo.html?f=$f" >/dev/null 2>&1
  d=1.8; [ "$f" = 7 ] && d=3.5
  printf "file '%s/f%s.png'\nduration %s\n" "$tmp" "$f" "$d" >> "$tmp/list.txt"
done
echo "file '$tmp/f7.png'" >> "$tmp/list.txt"
ffmpeg -y -loglevel error -f concat -safe 0 -i "$tmp/list.txt" -vf "scale=800:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=96[p];[b][p]paletteuse=dither=bayer:bayer_scale=4" -loop 0 assets/demo.gif
rm -rf "$tmp"; echo "wrote assets/demo.gif"
