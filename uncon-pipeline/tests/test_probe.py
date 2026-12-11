"""Tests for worker/probe.py against the clips from make_samples.sh.

Run:
    bash uncon-pipeline/tests/make_samples.sh /path/to/samples
    UNCON_SAMPLES=/path/to/samples python3 uncon-pipeline/tests/test_probe.py
"""

import os
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "worker"))
from probe import ProbeError, probe  # noqa: E402

SAMPLES = Path(os.environ.get("UNCON_SAMPLES", ""))


@unittest.skipUnless(SAMPLES.is_dir(), "set UNCON_SAMPLES to the samples directory")
class ProbeTests(unittest.TestCase):
    def test_landscape(self):
        r = probe(SAMPLES / "landscape_1080p30.mp4")
        self.assertEqual((r.display_width, r.display_height), (1920, 1080))
        self.assertEqual(r.orientation, "landscape")
        self.assertTrue(r.is_16x9)
        self.assertEqual(r.rotation, 0)
        self.assertFalse(r.variable_frame_rate)
        self.assertEqual(r.hdr, "sdr")
        self.assertEqual(r.audio_channels, 2)
        self.assertTrue(r.ok, r.flags)

    def test_rotate_flag_makes_portrait(self):
        r = probe(SAMPLES / "portrait_rotated_flag.mp4")
        self.assertEqual((r.coded_width, r.coded_height), (1920, 1080))
        self.assertIn(r.rotation, (90, 270))
        self.assertEqual((r.display_width, r.display_height), (1080, 1920))
        self.assertEqual(r.orientation, "portrait")
        self.assertFalse(r.is_16x9)

    def test_native_portrait(self):
        r = probe(SAMPLES / "portrait_native.mp4")
        self.assertEqual(r.rotation, 0)
        self.assertEqual(r.orientation, "portrait")
        self.assertEqual(r.audio_channels, 1)
        self.assertEqual(r.audio_sample_rate, 44100)

    def test_square(self):
        self.assertEqual(probe(SAMPLES / "square.mp4").orientation, "square")

    def test_vfr_detected(self):
        self.assertTrue(probe(SAMPLES / "vfr_720p.mp4").variable_frame_rate)

    def test_hlg_portrait(self):
        r = probe(SAMPLES / "portrait_hlg_hevc.mov")
        self.assertEqual(r.hdr, "hlg")
        self.assertEqual(r.bit_depth, 10)
        self.assertEqual(r.video_codec, "hevc")
        self.assertEqual(r.color_primaries, "bt2020")
        self.assertEqual(r.orientation, "portrait")

    def test_too_long_flagged_for_show_and_tell_only(self):
        r = probe(SAMPLES / "too_long_320s.mp4", "show_and_tell")
        self.assertTrue(any(f.startswith("too_long") for f in r.flags), r.flags)
        r = probe(SAMPLES / "too_long_320s.mp4", "speaker")
        self.assertFalse(any(f.startswith("too_long") for f in r.flags), r.flags)

    def test_no_audio_flagged(self):
        r = probe(SAMPLES / "no_audio.mp4")
        self.assertFalse(r.has_audio)
        self.assertTrue(any(f.startswith("no_audio") for f in r.flags))

    def test_garbage_raises(self):
        with self.assertRaises(ProbeError):
            probe(SAMPLES / "not_a_video.mp4")


if __name__ == "__main__":
    unittest.main(verbosity=2)
