"""Run one video through the local half of the pipeline: probe, rule check,
normalize, title card, join. No network, no Drive, no YouTube.

This is the tool for testing real phone clips by hand.

Usage:
    python3 process.py <video> <out-dir> --kind show_and_tell \
        --gaggle "Santa Fe" --title "Song Title" [--tune "Tune"] [--force]

Writes <out-dir>/final.mp4 plus report.json. A flagged video (too long, no
audio, tiny) stops after the probe unless --force is given.
Exit code 0 = final file made, 2 = flagged and stopped, 1 = failed.
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from dataclasses import asdict
from pathlib import Path

from card import card_clip, render_card
from join import join
from normalize import normalize
from probe import KINDS, ProbeError, probe


def process(src, out_dir, kind, gaggle, title, tune="", force=False, who="", turn="") -> dict:
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    result: dict = {"source": str(src), "kind": kind, "status": "received"}
    t0 = time.monotonic()

    def save():
        result["seconds"] = round(time.monotonic() - t0, 1)
        (out / "report.json").write_text(json.dumps(result, indent=2, ensure_ascii=False))
        return result

    try:
        r = probe(src, kind)
        result["probe"] = asdict(r)
        result["flags"] = r.flags
        if r.flags and not force:
            result["status"] = "flagged"
            return save()

        result["normalize"] = normalize(src, out / "normalized.mp4", kind, r, turn)
        render_card(kind, gaggle, title, tune, who).save(out / "card.png")
        card_clip(out / "card.png", out / "card.mp4")
        result["join"] = join(out / "card.mp4", out / "normalized.mp4", out / "final.mp4")
        result["final"] = str(out / "final.mp4")
        result["status"] = "processed"
        # Intermediates are cheap to rebuild; keep the card image for reference.
        (out / "normalized.mp4").unlink(missing_ok=True)
        (out / "card.mp4").unlink(missing_ok=True)
    except (ProbeError, Exception) as e:  # noqa: BLE001 - record and report
        result["status"] = "failed"
        result["error"] = str(e)[-1500:]
    return save()


def main() -> int:
    ap = argparse.ArgumentParser(description="Process one video locally.")
    ap.add_argument("video")
    ap.add_argument("out_dir")
    ap.add_argument("--kind", choices=KINDS, default="show_and_tell")
    ap.add_argument("--gaggle", default="")
    ap.add_argument("--title", default="")
    ap.add_argument("--tune", default="")
    ap.add_argument("--force", action="store_true", help="process even if flagged")
    ap.add_argument("--turn", choices=("left", "right"), default="",
                    help="quarter turn for footage shot sideways")
    a = ap.parse_args()
    res = process(a.video, a.out_dir, a.kind, a.gaggle, a.title, a.tune, a.force, turn=a.turn)
    print(json.dumps({k: res[k] for k in ("status", "flags", "final", "error", "seconds") if k in res},
                     indent=2, ensure_ascii=False))
    return {"processed": 0, "flagged": 2}.get(res["status"], 1)


if __name__ == "__main__":
    sys.exit(main())
