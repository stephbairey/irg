"""Probe an uploaded video and check it against the UnCon rules.

Step 1 of the UnCon video pipeline. Runs ffprobe, applies rotation metadata
before deciding orientation, and reports everything the normalize step needs:
display size, duration, frame rate (and whether it is variable), HDR flavour,
and audio format.

Usage:
    python3 probe.py <video> [--kind show_and_tell|memorial|speaker|workshop]

Prints a JSON report. Exit code 0 = ok, 2 = flagged for review, 1 = unreadable.
"""

from __future__ import annotations

import argparse
import json
import statistics
import subprocess
import sys
from dataclasses import asdict, dataclass, field
from fractions import Fraction
from pathlib import Path

KINDS = ("show_and_tell", "memorial", "speaker", "workshop")

# Seconds. Only Show and Tell has a cap; anything longer is flagged, never cut.
MAX_DURATION = {"show_and_tell": 300.0}
# Container durations run a frame or two over; don't flag a 5:00 video for that.
DURATION_GRACE = 1.0

HDR_TRANSFERS = {"smpte2084": "pq", "arib-std-b67": "hlg"}
# How many seconds of packets to sample when testing for variable frame rate.
VFR_SAMPLE_SECONDS = 30
# Frame intervals deviating more than this fraction from the median count as VFR.
VFR_TOLERANCE = 0.10


class ProbeError(RuntimeError):
    """The file could not be read as a video."""


@dataclass
class ProbeReport:
    path: str
    container: str
    duration: float
    size_bytes: int
    # Video, as stored in the file.
    video_codec: str
    coded_width: int
    coded_height: int
    rotation: int  # degrees clockwise needed for display: 0, 90, 180, 270
    sar: str  # sample aspect ratio, "1:1" for square pixels
    # Video, as a viewer sees it (rotation and SAR applied).
    display_width: int
    display_height: int
    orientation: str  # landscape | portrait | square
    is_16x9: bool
    # Timing.
    avg_fps: float
    nominal_fps: float
    variable_frame_rate: bool
    # Colour.
    pix_fmt: str
    bit_depth: int
    color_transfer: str
    color_primaries: str
    color_space: str
    hdr: str  # sdr | hlg | pq
    dolby_vision: bool
    # Audio.
    has_audio: bool
    audio_codec: str | None
    audio_sample_rate: int | None
    audio_channels: int | None
    audio_layout: str | None
    # Rule check.
    kind: str
    flags: list[str] = field(default_factory=list)

    @property
    def ok(self) -> bool:
        return not self.flags


def _run_ffprobe(args: list[str]) -> dict:
    try:
        out = subprocess.run(
            ["ffprobe", "-v", "error", "-of", "json", *args],
            capture_output=True,
            text=True,
            check=True,
            timeout=120,
        )
    except subprocess.CalledProcessError as e:
        raise ProbeError(e.stderr.strip() or "ffprobe failed") from e
    except subprocess.TimeoutExpired as e:
        raise ProbeError("ffprobe timed out") from e
    return json.loads(out.stdout or "{}")


def _fraction(value: str | None) -> Fraction:
    if not value or value in ("0/0", "N/A"):
        return Fraction(0)
    try:
        return Fraction(value)
    except (ValueError, ZeroDivisionError):
        return Fraction(0)


def _rotation(stream: dict) -> int:
    """Degrees clockwise the stored frame must be turned for display.

    Phones store portrait video as landscape plus a display matrix. ffprobe
    reports that as side data `rotation` (counter-clockwise, so -90 means turn
    90 clockwise); older files use a `rotate` tag (already clockwise).
    """
    for sd in stream.get("side_data_list", []):
        if "rotation" in sd:
            try:
                return int(round(-float(sd["rotation"]))) % 360
            except (TypeError, ValueError):
                pass
    tag = (stream.get("tags") or {}).get("rotate")
    if tag is not None:
        try:
            return int(round(float(tag))) % 360
        except ValueError:
            pass
    return 0


def _is_variable_frame_rate(path: str, nominal: Fraction, avg: Fraction) -> bool:
    """Measure real frame intervals instead of trusting the header rates."""
    data = _run_ffprobe(
        [
            "-select_streams", "v:0",
            "-read_intervals", f"%+{VFR_SAMPLE_SECONDS}",
            "-show_entries", "packet=pts_time",
            path,
        ]
    )
    times = []
    for p in data.get("packets", []):
        try:
            times.append(float(p["pts_time"]))
        except (KeyError, ValueError):
            continue
    times.sort()  # packets arrive in decode order; B-frames shuffle pts
    deltas = [b - a for a, b in zip(times, times[1:]) if b > a]
    if len(deltas) < 10:
        # Too short to measure; fall back to the header.
        return bool(nominal and avg and abs(nominal - avg) / nominal > 0.01)
    median = statistics.median(deltas)
    off = sum(1 for d in deltas if abs(d - median) / median > VFR_TOLERANCE)
    # Allow the odd dropped frame; real VFR has many irregular intervals.
    return off / len(deltas) > 0.02


def probe(path: str | Path, kind: str = "show_and_tell") -> ProbeReport:
    if kind not in KINDS:
        raise ValueError(f"unknown kind {kind!r}; expected one of {KINDS}")
    path = str(path)
    data = _run_ffprobe(["-show_format", "-show_streams", path])
    streams = data.get("streams", [])
    fmt = data.get("format", {})

    # Skip cover art / thumbnails that some containers expose as video streams.
    videos = [
        s for s in streams
        if s.get("codec_type") == "video"
        and not (s.get("disposition") or {}).get("attached_pic")
    ]
    if not videos:
        raise ProbeError("no video stream found")
    v = videos[0]
    audios = [s for s in streams if s.get("codec_type") == "audio"]
    a = audios[0] if audios else None

    coded_w, coded_h = int(v["width"]), int(v["height"])
    rotation = _rotation(v)

    sar = _fraction((v.get("sample_aspect_ratio") or "1:1").replace(":", "/"))
    if sar <= 0:
        sar = Fraction(1)
    w, h = round(coded_w * sar), coded_h
    if rotation in (90, 270):
        w, h = h, w

    ratio = w / h
    if abs(ratio - 1) < 0.02:
        orientation = "square"
    elif ratio > 1:
        orientation = "landscape"
    else:
        orientation = "portrait"

    duration = float(fmt.get("duration") or v.get("duration") or 0)
    nominal = _fraction(v.get("r_frame_rate"))
    avg = _fraction(v.get("avg_frame_rate"))

    transfer = v.get("color_transfer") or "unknown"
    hdr = HDR_TRANSFERS.get(transfer, "sdr")
    dolby_vision = any(
        "DOVI" in (sd.get("side_data_type") or "") for sd in v.get("side_data_list", [])
    )
    try:
        bit_depth = int(v.get("bits_per_raw_sample") or 0)
    except ValueError:
        bit_depth = 0
    pix_fmt = v.get("pix_fmt") or "unknown"
    if not bit_depth:
        bit_depth = 10 if "10" in pix_fmt else 12 if "12" in pix_fmt else 8

    report = ProbeReport(
        path=path,
        container=fmt.get("format_name", "unknown"),
        duration=round(duration, 3),
        size_bytes=int(fmt.get("size") or 0),
        video_codec=v.get("codec_name", "unknown"),
        coded_width=coded_w,
        coded_height=coded_h,
        rotation=rotation,
        sar=f"{sar.numerator}:{sar.denominator}",
        display_width=w,
        display_height=h,
        orientation=orientation,
        is_16x9=abs(ratio - 16 / 9) < 0.01,
        avg_fps=round(float(avg), 3),
        nominal_fps=round(float(nominal), 3),
        variable_frame_rate=_is_variable_frame_rate(path, nominal, avg),
        pix_fmt=pix_fmt,
        bit_depth=bit_depth,
        color_transfer=transfer,
        color_primaries=v.get("color_primaries") or "unknown",
        color_space=v.get("color_space") or "unknown",
        hdr=hdr,
        dolby_vision=dolby_vision,
        has_audio=a is not None,
        audio_codec=a.get("codec_name") if a else None,
        audio_sample_rate=int(a["sample_rate"]) if a and a.get("sample_rate") else None,
        audio_channels=int(a["channels"]) if a and a.get("channels") else None,
        audio_layout=a.get("channel_layout") if a else None,
        kind=kind,
    )
    report.flags = check_rules(report)
    return report


def check_rules(r: ProbeReport) -> list[str]:
    """Reasons a human should look at this before it goes further."""
    flags = []
    cap = MAX_DURATION.get(r.kind)
    if cap and r.duration > cap + DURATION_GRACE:
        m, s = divmod(int(round(r.duration)), 60)
        flags.append(
            f"too_long: {m}:{s:02d} is over the {int(cap // 60)}-minute limit for {r.kind}"
        )
    if r.duration <= 0:
        flags.append("no_duration: could not read a duration")
    if not r.has_audio:
        flags.append("no_audio: the file has no audio track")
    if min(r.display_width, r.display_height) < 360:
        flags.append(
            f"low_resolution: {r.display_width}x{r.display_height} will look soft at 1080p"
        )
    return flags


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("video")
    ap.add_argument("--kind", choices=KINDS, default="show_and_tell")
    args = ap.parse_args()
    try:
        report = probe(args.video, args.kind)
    except ProbeError as e:
        print(json.dumps({"path": args.video, "error": str(e)}, indent=2))
        return 1
    print(json.dumps({**asdict(report), "ok": report.ok}, indent=2))
    return 0 if report.ok else 2


if __name__ == "__main__":
    sys.exit(main())
