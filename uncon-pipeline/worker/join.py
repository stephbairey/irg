"""Join the title card clip and the normalized video into the final MP4.

Step 5 of the UnCon video pipeline. Both inputs come out of this pipeline
with identical encoding (see normalize.VIDEO_ENCODE / AUDIO_ENCODE), so they
are joined by stream copy: no second encode, no quality loss, and it takes
seconds. The result is then decoded end to end to prove the join is clean.

Usage:
    python3 join.py <card.mp4> <video.mp4> <final.mp4>
"""

from __future__ import annotations

import argparse
import json
import sys
import tempfile
from pathlib import Path

from normalize import NormalizeError, _ffmpeg
from probe import probe

# Fields that must match for a stream-copy join to be safe.
MATCH_FIELDS = (
    "video_codec", "coded_width", "coded_height", "pix_fmt", "avg_fps",
    "color_transfer", "audio_codec", "audio_sample_rate", "audio_channels",
)


class JoinError(RuntimeError):
    pass


def join(card: str | Path, video: str | Path, dst: str | Path) -> dict:
    card, video, dst = Path(card).resolve(), Path(video).resolve(), Path(dst)
    c, v = probe(card, "speaker"), probe(video, "speaker")  # kind is irrelevant here
    diff = [f for f in MATCH_FIELDS if getattr(c, f) != getattr(v, f)]
    if diff:
        raise JoinError(f"card and video differ in {', '.join(diff)}; cannot stream-copy")

    with tempfile.NamedTemporaryFile("w", suffix=".txt", delete=False) as f:
        for p in (card, video):
            escaped = str(p).replace("'", "'\\''")
            f.write(f"file '{escaped}'\n")
        listing = f.name
    try:
        _ffmpeg([
            "-f", "concat", "-safe", "0", "-i", listing,
            "-map", "0:v:0", "-map", "0:a:0", "-c", "copy",
            "-movflags", "+faststart", str(dst),
        ])
    finally:
        Path(listing).unlink(missing_ok=True)

    # Decode the whole file; any error at the seam shows up here.
    try:
        err = _ffmpeg(["-v", "error", "-xerror", "-i", str(dst), "-f", "null", "-"])
    except NormalizeError as e:
        raise JoinError(f"joined file does not decode cleanly: {e}") from e
    if err.strip():
        raise JoinError(f"joined file does not decode cleanly: {err.strip()[:500]}")

    out = probe(dst, "speaker")
    expected = c.duration + v.duration
    if abs(out.duration - expected) > 0.25:
        raise JoinError(f"joined duration {out.duration}s, expected about {expected:.2f}s")
    if out.variable_frame_rate:
        raise JoinError("joined file has an irregular frame rate at the seam")
    return {"output": str(dst), "duration": out.duration,
            "card_seconds": c.duration, "video_seconds": v.duration}


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("card")
    ap.add_argument("video")
    ap.add_argument("output")
    args = ap.parse_args()
    try:
        print(json.dumps(join(args.card, args.video, args.output), indent=2))
    except (JoinError, Exception) as e:  # noqa: BLE001 - CLI boundary
        print(json.dumps({"error": str(e)}, indent=2))
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
