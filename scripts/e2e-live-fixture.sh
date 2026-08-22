#!/usr/bin/env bash
# True live-stream fixture for E2E: ffmpeg generates an endless test source
# into a sliding-window HLS playlist (2s segments, 6-entry window) served on
# :9090. The window slides continuously, so back-seeks legitimately produce
# BEHIND_LIVE_WINDOW conditions and exercise the adapter's live-edge
# recovery.
#
# Content-type note: Media3's HLS manifest loader rejects
# application/vnd.apple.mpegurl (python's default guess for .m3u8) with
# ERROR_CODE_IO_INVALID_HTTP_CONTENT_TYPE before parsing a single byte, so
# the server below registers application/x-mpegurl explicitly.
#
# Usage: scripts/e2e-live-fixture.sh   (runs until killed)
set -euo pipefail

FF="$(ls /nix/store/*ffmpeg*/bin/ffmpeg 2>/dev/null | head -1)"
[ -z "$FF" ] && { echo "ffmpeg not found (nix build nixpkgs#ffmpeg)" >&2; exit 1; }

# Refuse to start if a stale server holds the port — a zombie without the
# correct mime mapping produces 2004s that look like library bugs.
if lsof -ti :9090 >/dev/null 2>&1; then
  echo "Port 9090 busy — killing stale fixture server" >&2
  lsof -ti :9090 | xargs kill -9 2>/dev/null || true
  sleep 1
fi

DIR=/tmp/aviation-live-fixture
rm -rf "$DIR" && mkdir -p "$DIR/live"

SERVER_PID=""
FFMPEG_PID=""
cleanup() {
  [ -n "$FFMPEG_PID" ] && kill "$FFMPEG_PID" 2>/dev/null || true
  kill "$SERVER_PID" 2>/dev/null || true
}
trap cleanup EXIT

python3 -c "import functools, http.server, mimetypes; mimetypes.add_type('application/x-mpegurl', '.m3u8'); handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory='/tmp/aviation-live-fixture'); http.server.ThreadingHTTPServer(('0.0.0.0', 9090), handler).serve_forever()" &
SERVER_PID=$!
sleep 1

"$FF" -re -hide_banner -loglevel error \
  -f lavfi -i "testsrc=size=640x360:rate=15" \
  -f lavfi -i "sine=frequency=440" \
  -c:v libx264 -profile:v baseline -pix_fmt yuv420p -preset veryfast -g 30 \
  -c:a aac -b:a 64k \
  -f hls -hls_time 2 -hls_list_size 6 \
  -hls_flags delete_segments+round_durations+independent_segments \
  -hls_segment_filename "/tmp/aviation-live-fixture/live/seg%d.ts" \
  /tmp/aviation-live-fixture/live/index.m3u8 &
FFMPEG_PID=$!

wait $FFMPEG_PID
