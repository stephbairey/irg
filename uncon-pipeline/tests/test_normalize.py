"""Tests for worker/normalize.py against the clips from make_samples.sh.

Run:
    UNCON_SAMPLES=/path/to/samples UNCON_OUT=/path/to/out \
        python3 uncon-pipeline/tests/test_normalize.py
"""

import json
import os
import re
import subprocess
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "worker"))
from normalize import normalize  # noqa: E402
from probe import probe  # noqa: E402

SAMPLES = Path(os.environ.get("UNCON_SAMPLES", ""))
OUT = Path(os.environ.get("UNCON_OUT", ""))

CASES = {
    "landscape_1080p30.mp4": "fill",
    "portrait_rotated_flag.mp4": "blurred_backdrop",
    "portrait_native.mp4": "blurred_backdrop",
    "square.mp4": "blurred_backdrop",
    "vfr_720p.mp4": "fill",
    "portrait_hlg_hevc.mov": "blurred_backdrop",
    "no_audio.mp4": "fill",
}


def loudness(path: Path) -> float:
    err = subprocess.run(
        ["ffmpeg", "-hide_banner", "-nostdin", "-i", str(path), "-vn",
         "-af", "loudnorm=print_format=json", "-f", "null", "-"],
        capture_output=True, text=True, check=True,
    ).stderr
    return float(json.loads(re.search(r"\{[^{}]*\}", err, re.S).group(0))["input_i"])


@unittest.skipUnless(SAMPLES.is_dir() and str(OUT) != ".", "set UNCON_SAMPLES and UNCON_OUT")
class NormalizeTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        OUT.mkdir(parents=True, exist_ok=True)
        cls.results = {}
        for name in CASES:
            dst = OUT / (Path(name).stem + ".norm.mp4")
            cls.results[name] = (normalize(SAMPLES / name, dst), dst)

    def test_house_format(self):
        for name, (info, dst) in self.results.items():
            with self.subTest(name):
                src, r = probe(SAMPLES / name), probe(dst)
                self.assertEqual((r.coded_width, r.coded_height), (1920, 1080))
                self.assertEqual((r.display_width, r.display_height), (1920, 1080))
                self.assertEqual(r.rotation, 0)
                self.assertEqual(r.sar, "1:1")
                self.assertEqual(r.video_codec, "h264")
                self.assertEqual(r.pix_fmt, "yuv420p")
                self.assertEqual(r.avg_fps, 30.0)
                self.assertFalse(r.variable_frame_rate)
                self.assertEqual(r.hdr, "sdr")
                self.assertEqual(r.color_transfer, "bt709")
                self.assertEqual(r.color_primaries, "bt709")
                self.assertEqual(r.audio_codec, "aac")
                self.assertEqual(r.audio_sample_rate, 48000)
                self.assertEqual(r.audio_channels, 2)
                self.assertAlmostEqual(r.duration, src.duration, delta=0.15)
                self.assertEqual(info["layout"], CASES[name])

    def test_loudness_on_target(self):
        for name, (info, dst) in self.results.items():
            if info["audio"] != "normalized":
                continue
            with self.subTest(name):
                self.assertAlmostEqual(loudness(dst), -16.0, delta=1.0)

    def test_hdr_is_tone_mapped(self):
        self.assertEqual(self.results["portrait_hlg_hevc.mov"][0]["tone_mapped"], "hlg")

    def test_vfr_is_fixed(self):
        self.assertTrue(self.results["vfr_720p.mp4"][0]["frame_rate_fixed"])

    def test_missing_audio_gets_silence(self):
        self.assertEqual(self.results["no_audio.mp4"][0]["audio"], "silence_added")

    def test_metadata_stripped(self):
        _, dst = self.results["portrait_rotated_flag.mp4"]
        out = subprocess.run(
            ["ffprobe", "-v", "error", "-of", "json", "-show_entries", "format_tags", str(dst)],
            capture_output=True, text=True, check=True,
        ).stdout
        tags = {k.lower() for k in json.loads(out).get("format", {}).get("tags", {})}
        self.assertFalse(tags & {"location", "com.apple.quicktime.location.iso6709",
                                 "com.apple.quicktime.make", "com.apple.quicktime.model"})


if __name__ == "__main__":
    unittest.main(verbosity=2)
