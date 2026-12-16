#!/usr/bin/env bash
# Backup only. Converts any raw recording (a screen recording, a .webm or .mov
# from the app's fallback export…) into the same final MP4 settings the app uses:
# H.264 High, yuv420p, constant 30 fps, ~14 Mbps · AAC 48 kHz stereo 320 kbps ·
# −14 LUFS (two-pass loudnorm, −1 dBTP) · metadata at the front (faststart).
#
# Usage:  ./finish.sh input.mov [output.mp4]
# Needs ffmpeg:  brew install ffmpeg
set -euo pipefail

if ! command -v ffmpeg >/dev/null || ! command -v ffprobe >/dev/null; then
  echo "ffmpeg isn't installed. Install it with:  brew install ffmpeg" >&2
  exit 1
fi
if [ $# -lt 1 ]; then
  echo "Usage: ./finish.sh input.mov [output.mp4]" >&2
  exit 1
fi

in="$1"
out="${2:-${in%.*}-final.mp4}"

if [ -z "$(ffprobe -v error -select_streams v:0 -show_entries stream=codec_type -of csv=p=0 "$in")" ]; then
  echo "That file has no video. Use the app's Memo button to turn audio into videos." >&2
  exit 1
fi

echo "Measuring loudness…"
stats=$(ffmpeg -hide_banner -nostats -i "$in" -vn \
  -af loudnorm=I=-14:TP=-1:LRA=11:print_format=json -f null - 2>&1 | sed -n '/^{/,/^}/p')
get() { echo "$stats" | sed -n "s/.*\"$1\" : \"\([^\"]*\)\".*/\1/p"; }

echo "Encoding → $out"
ffmpeg -hide_banner -y -i "$in" \
  -vf "fps=30,format=yuv420p" -fps_mode cfr \
  -c:v libx264 -profile:v high -preset slow -b:v 14M -maxrate 16M -bufsize 28M -g 60 \
  -af "loudnorm=I=-14:TP=-1:LRA=11:measured_I=$(get input_i):measured_TP=$(get input_tp):measured_LRA=$(get input_lra):measured_thresh=$(get input_thresh):offset=$(get target_offset):linear=true,aresample=48000" \
  -c:a aac -b:a 320k -ar 48000 -ac 2 \
  -movflags +faststart \
  "$out"

echo "Done: $out"
