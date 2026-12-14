"""Normalize an uploaded video to the UnCon house format.

Step 3 of the UnCon video pipeline. Output is always:
    1920x1080, H.264 High, yuv420p, BT.709 SDR, constant 30 fps,
    AAC 48 kHz stereo at about -16 LUFS, faststart MP4, source metadata stripped.

Portrait, square and other non-16:9 video is centred over a blurred, scaled-up
copy of itself. HDR (HLG, PQ, Dolby Vision with an HLG/PQ base layer) is
tone-mapped to SDR. Loudness is two-pass EBU R128.

Usage:
    python3 normalize.py <input> <output.mp4> [--kind show_and_tell]
"""

from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
from dataclasses import replace
from pathlib import Path

from probe import KINDS, ProbeReport, probe

WIDTH, HEIGHT, FPS = 1920, 1080, 30
# Shared with the title card so the two join without re-encoding surprises.
TIMESCALE = 30000
AUDIO_RATE = 48000
LOUDNESS = {"I": -16.0, "TP": -1.5, "LRA": 11.0}
# Nominal peak luminance handed to the tone-mapper, per HDR flavour.
HDR_NPL = {"hlg": 100, "pq": 100}

# The last word on how every frame is labelled. The -color_* options below are
# not enough: ffmpeg 7.1 carries a source's own labels (even "reserved" or
# "unknown") through to the output, and the card and the video must match
# exactly to be joined without re-encoding.
TAG_709 = "setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv"

VIDEO_ENCODE = [
    "-c:v", "libx264", "-preset", "medium", "-crf", "18",
    "-profile:v", "high", "-level:v", "4.1", "-pix_fmt", "yuv420p",
    "-g", str(FPS * 2), "-r", str(FPS), "-fps_mode", "cfr",
    "-video_track_timescale", str(TIMESCALE),
    "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709",
    "-color_range", "tv",
]
AUDIO_ENCODE = ["-c:a", "aac", "-b:a", "192k", "-ar", str(AUDIO_RATE), "-ac", "2"]


class NormalizeError(RuntimeError):
    pass


def _ffmpeg(args: list[str], timeout: int = 4 * 3600) -> str:
    """Run ffmpeg, return stderr (where filters print their measurements)."""
    cmd = ["ffmpeg", "-hide_banner", "-nostdin", "-y", *args]
    try:
        p = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
    except subprocess.TimeoutExpired as e:
        raise NormalizeError("ffmpeg timed out") from e
    if p.returncode != 0:
        raise NormalizeError(p.stderr.strip()[-2000:] or "ffmpeg failed")
    return p.stderr


TURNS = {"left": "transpose=2", "right": "transpose=1"}  # quarter turns


def turned(r: ProbeReport, turn: str) -> ProbeReport:
    """The report as it reads after a manual quarter turn."""
    if turn not in TURNS:
        raise ValueError("turn must be 'left' or 'right'")
    w, h = r.display_height, r.display_width
    ratio = w / h
    orientation = "square" if abs(ratio - 1) < 0.02 else "landscape" if ratio > 1 else "portrait"
    return replace(r, display_width=w, display_height=h, orientation=orientation,
                   is_16x9=abs(ratio - 16 / 9) < 0.01)


def video_filter(r: ProbeReport, turn: str = "") -> str:
    """Build the video half of the filtergraph: [0:v:0] in, [v] out.

    ffmpeg applies the rotation flag itself (autorotate), so the chain sees
    frames the way the file says is up. `turn` adds a manual quarter turn on
    top, for footage shot sideways with the phone's rotation locked; `r` must
    already be the turned() report.
    """
    fit = (
        f"scale={WIDTH}:{HEIGHT}:force_original_aspect_ratio=decrease"
        ":force_divisible_by=2:flags=lanczos"
    )
    # Frame rate and size first: tone-mapping 4K60 at full size is slow.
    chain = [TURNS[turn]] if turn else []
    chain += [f"fps={FPS}", f"scale={WIDTH}:{HEIGHT}:flags=lanczos" if r.is_16x9 else fit]

    if r.hdr in HDR_NPL:
        tin = "arib-std-b67" if r.hdr == "hlg" else "smpte2084"
        chain += [
            f"zscale=tin={tin}:pin=bt2020:min=bt2020nc:rin=tv:t=linear:npl={HDR_NPL[r.hdr]}",
            "format=gbrpf32le",
            "zscale=p=bt709",
            "tonemap=tonemap=hable:desat=0",
            "zscale=t=bt709:m=bt709:r=tv",
        ]
    else:
        # SD phone/camcorder footage is often BT.601; land everything on 709.
        chain.append("scale=out_color_matrix=bt709:out_range=tv")

    chain += ["format=yuv420p", "setsar=1"]
    head = "[0:v:0]" + ",".join(chain)

    if r.is_16x9:
        return f"{head},{TAG_709}[v]"

    # Blurred backdrop: blur a small copy (cheap), then scale it up to cover.
    return (
        f"{head},split[fg][bgsrc];"
        f"[bgsrc]scale=480:270:force_original_aspect_ratio=increase,crop=480:270,"
        f"gblur=sigma=12,scale={WIDTH}:{HEIGHT}:flags=bicubic,"
        f"eq=brightness=-0.10:saturation=0.9[bg];"
        f"[bg][fg]overlay=(W-w)/2:(H-h)/2,setsar=1,format=yuv420p,{TAG_709}[v]"
    )


def measure_loudness(src: str) -> dict | None:
    """First loudnorm pass. Returns None when the audio is silent."""
    spec = f"loudnorm=I={LOUDNESS['I']}:TP={LOUDNESS['TP']}:LRA={LOUDNESS['LRA']}:print_format=json"
    err = _ffmpeg(["-i", src, "-map", "0:a:0", "-vn", "-af", spec, "-f", "null", "-"])
    m = re.search(r"\{[^{}]*\"input_i\"[^{}]*\}", err, re.S)
    if not m:
        raise NormalizeError("could not read loudness measurement")
    data = json.loads(m.group(0))
    try:
        if float(data["input_i"]) < -69:  # "-inf" also lands here via ValueError
            return None
    except ValueError:
        return None
    return data


def audio_filter(measured: dict | None) -> str:
    """Audio half of the filtergraph: [0:a:0] in, [a] out."""
    resample = f"aresample={AUDIO_RATE}:async=1:first_pts=0"
    if measured is None:
        return f"[0:a:0]{resample}[a]"
    ln = (
        f"loudnorm=I={LOUDNESS['I']}:TP={LOUDNESS['TP']}:LRA={LOUDNESS['LRA']}"
        f":measured_I={measured['input_i']}:measured_TP={measured['input_tp']}"
        f":measured_LRA={measured['input_lra']}:measured_thresh={measured['input_thresh']}"
        f":offset={measured['target_offset']}:linear=true"
    )
    # loudnorm upsamples to 192 kHz internally; resample after it.
    return f"[0:a:0]{ln},{resample}[a]"


def normalize(src: str | Path, dst: str | Path, kind: str = "show_and_tell",
              report: ProbeReport | None = None, turn: str = "") -> dict:
    src, dst = str(src), str(dst)
    r = report or probe(src, kind)
    if turn:
        r = turned(r, turn)

    inputs = ["-i", src]
    if r.has_audio:
        measured = measure_loudness(src)
        graph = video_filter(r, turn) + ";" + audio_filter(measured)
        audio_map = ["-map", "[a]"]
    else:
        # No audio track: add silence so the file still joins and uploads.
        measured = None
        inputs += ["-f", "lavfi", "-i", f"anullsrc=r={AUDIO_RATE}:cl=stereo"]
        graph = video_filter(r, turn)
        audio_map = ["-map", "1:a:0", "-shortest"]

    _ffmpeg([
        *inputs,
        "-filter_complex", graph,
        "-map", "[v]", *audio_map,
        *VIDEO_ENCODE, *AUDIO_ENCODE,
        # Drop phone metadata (GPS, device, owner) and chapters.
        "-map_metadata", "-1", "-map_chapters", "-1",
        "-movflags", "+faststart",
        dst,
    ])

    return {
        "source": src,
        "output": dst,
        "layout": "fill" if r.is_16x9 else "blurred_backdrop",
        "turned": turn or None,
        "tone_mapped": r.hdr if r.hdr in HDR_NPL else None,
        "frame_rate_fixed": r.variable_frame_rate or abs(r.avg_fps - FPS) > 0.01,
        "loudness_in": float(measured["input_i"]) if measured else None,
        "audio": "normalized" if measured else ("silence_added" if not r.has_audio else "silent_passthrough"),
    }


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("input")
    ap.add_argument("output")
    ap.add_argument("--kind", choices=KINDS, default="show_and_tell")
    args = ap.parse_args()
    try:
        print(json.dumps(normalize(args.input, args.output, args.kind), indent=2))
    except Exception as e:  # noqa: BLE001 - CLI boundary
        print(json.dumps({"source": args.input, "error": str(e)}, indent=2))
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
