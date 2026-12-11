#!/usr/bin/env bash
# Generate synthetic test clips for the UnCon pipeline.
# Usage: make_samples.sh <output-dir>
# These stand in for real phone footage. A real iPhone HDR (Dolby Vision)
# clip still has to be tested by hand; ffmpeg cannot synthesize one.
set -euo pipefail
OUT="${1:?usage: make_samples.sh <output-dir>}"
mkdir -p "$OUT"
FF=(ffmpeg -hide_banner -loglevel error -y)
TONE=(-f lavfi -i "sine=frequency=440:sample_rate=44100")
X264=(-c:v libx264 -preset ultrafast -pix_fmt yuv420p)
AAC=(-c:a aac -b:a 96k)

# 1. Plain landscape 1080p30 SDR, stereo.
"${FF[@]}" -f lavfi -i "testsrc2=size=1920x1080:rate=30" "${TONE[@]}" -t 6 \
  "${X264[@]}" "${AAC[@]}" -ac 2 "$OUT/landscape_1080p30.mp4"

# 2. Phone-style portrait: stored 1920x1080 landscape with a rotate flag.
"${FF[@]}" -display_rotation 90 -i "$OUT/landscape_1080p30.mp4" -c copy \
  "$OUT/portrait_rotated_flag.mp4"

# 3. True portrait pixels (1080x1920), no flag, mono 44.1 kHz.
"${FF[@]}" -f lavfi -i "testsrc2=size=1080x1920:rate=30" "${TONE[@]}" -t 6 \
  "${X264[@]}" "${AAC[@]}" -ac 1 "$OUT/portrait_native.mp4"

# 4. Square.
"${FF[@]}" -f lavfi -i "testsrc2=size=1080x1080:rate=30" "${TONE[@]}" -t 6 \
  "${X264[@]}" "${AAC[@]}" "$OUT/square.mp4"

# 5. Variable frame rate: randomly drop frames, keep original timestamps.
"${FF[@]}" -f lavfi -i "testsrc2=size=1280x720:rate=30" "${TONE[@]}" -t 6 \
  -vf "select='gt(random(0),0.35)'" -fps_mode vfr \
  "${X264[@]}" "${AAC[@]}" "$OUT/vfr_720p.mp4"

# 6. HLG HDR, 10-bit HEVC, portrait via rotate flag (closest to an iPhone clip).
"${FF[@]}" -f lavfi -i "testsrc2=size=1920x1080:rate=30" "${TONE[@]}" -t 6 \
  -c:v libx265 -preset ultrafast -pix_fmt yuv420p10le -tag:v hvc1 \
  -color_primaries bt2020 -color_trc arib-std-b67 -colorspace bt2020nc \
  -x265-params "log-level=error:colorprim=bt2020:transfer=arib-std-b67:colormatrix=bt2020nc" \
  "${AAC[@]}" "$OUT/_hlg_tmp.mp4"
"${FF[@]}" -display_rotation 90 -i "$OUT/_hlg_tmp.mp4" -c copy "$OUT/portrait_hlg_hevc.mov"
rm "$OUT/_hlg_tmp.mp4"

# 7. Too long for Show and Tell (5:20), tiny so it encodes fast.
"${FF[@]}" -f lavfi -i "testsrc2=size=640x360:rate=10" "${TONE[@]}" -t 320 \
  "${X264[@]}" "${AAC[@]}" "$OUT/too_long_320s.mp4"

# 8. No audio track.
"${FF[@]}" -f lavfi -i "testsrc2=size=1280x720:rate=30" -t 4 \
  "${X264[@]}" "$OUT/no_audio.mp4"

# 9. Not a video at all.
echo "this is not a video" > "$OUT/not_a_video.mp4"

ls -la "$OUT"
