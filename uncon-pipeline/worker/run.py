"""The UnCon video worker: pulls finished uploads from R2 and runs each one
through probe, rule check, normalize, title card, join, Drive archive and the
status sheet.

    python3 run.py                 poll forever (what the Docker container runs)
    python3 run.py --once          handle whatever is waiting, then exit
    python3 run.py --list          show what is in the bucket and its state
    python3 run.py --force ID      process a flagged submission anyway
    python3 run.py --retry ID      try a failed submission again
    python3 run.py --discard ID    delete a submission's files from R2
    python3 run.py --turn ID left  re-make an archived video turned a quarter
                                   turn (left or right) and replace the final

What happens to a submission:
    processed ok   -> original, final.mp4, card and report archived to Drive,
                      sheet row "archived", files removed from R2
    flagged        -> original and report archived, sheet row "flagged", files
                      stay in R2 until --force or --discard
    link instead   -> sheet row "flagged" with the link; nothing is fetched
    same file again-> sheet row "flagged" as a duplicate; nothing is archived
    error          -> sheet row "failed"; retried on later polls, 3 tries in all

YouTube upload is a separate, deliberate step: see youtube.py. With
UNCON_YOUTUBE_AUTO=1 the worker also uploads every "archived" submission (as
private) at the end of each sweep.

Settings (environment):
    UNCON_R2_FILE        three lines: access key id, secret, S3 endpoint
                         (default ~/.irg-uncon-r2.txt)
    UNCON_R2_BUCKET      default irg-uncon-uploads
    UNCON_WORK_DIR       scratch space, default /tmp/uncon-work
    UNCON_POLL_SECONDS   default 120
    UNCON_DRIVE_ROOT     Drive folder name (see archive.py)
    UNCON_YOUTUBE_AUTO   1 = upload archived videos to YouTube after each sweep
    UNCON_EMAIL          1 = send the "we got it" and Web Granny emails (notify.py)
    UNCON_YOUTUBE_CHANNEL  channel id uploads must go to (see youtube.py)
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import sys
import time
import traceback
from datetime import datetime, timezone
from pathlib import Path

import boto3
from botocore.config import Config
from botocore.exceptions import ClientError

import notify
import status
from archive import archive, drive_service, fetch, find_original_by_hash
from process import process
from templates import youtube_text

R2_FILE = Path(os.environ.get("UNCON_R2_FILE", "~/.irg-uncon-r2.txt")).expanduser()
BUCKET = os.environ.get("UNCON_R2_BUCKET", "irg-uncon-uploads")
WORK = Path(os.environ.get("UNCON_WORK_DIR", "/tmp/uncon-work"))
POLL = int(os.environ.get("UNCON_POLL_SECONDS", "120"))
MAX_ATTEMPTS = 3
PREFIX = "incoming/"


def log(msg: str) -> None:
    print(f"{datetime.now(timezone.utc):%Y-%m-%d %H:%M:%S} {msg}", flush=True)


def r2():
    key, secret, endpoint = [
        ln.strip() for ln in R2_FILE.read_text(encoding="utf-8-sig").splitlines() if ln.strip()
    ][:3]
    return boto3.client(
        "s3", endpoint_url=endpoint, aws_access_key_id=key, aws_secret_access_key=secret,
        region_name="auto", config=Config(signature_version="s3v4", retries={"max_attempts": 5}),
    )


def _get_json(s3, key: str) -> dict | None:
    try:
        return json.loads(s3.get_object(Bucket=BUCKET, Key=key)["Body"].read())
    except ClientError as e:
        if e.response["Error"]["Code"] in ("NoSuchKey", "404"):
            return None
        raise


def _put_json(s3, key: str, value: dict) -> None:
    s3.put_object(Bucket=BUCKET, Key=key, Body=json.dumps(value, indent=2).encode(),
                  ContentType="application/json")


def waiting(s3) -> list[str]:
    """Submission ids that have a ready.json, oldest first."""
    ids = []
    for page in s3.get_paginator("list_objects_v2").paginate(Bucket=BUCKET, Prefix=PREFIX):
        for obj in page.get("Contents", []):
            parts = obj["Key"].split("/")
            if len(parts) == 3 and parts[2] == "ready.json":
                ids.append((obj["LastModified"], parts[1]))
    return [i for _, i in sorted(ids)]


def discard(s3, sid: str) -> int:
    keys = [o["Key"] for page in s3.get_paginator("list_objects_v2").paginate(
        Bucket=BUCKET, Prefix=f"{PREFIX}{sid}/") for o in page.get("Contents", [])]
    for k in keys:
        s3.delete_object(Bucket=BUCKET, Key=k)
    return len(keys)


def _sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for block in iter(lambda: f.read(1024 * 1024), b""):
            h.update(block)
    return h.hexdigest()


def _length(seconds: float) -> str:
    m, s = divmod(int(round(seconds)), 60)
    return f"{m}:{s:02d}"


def _sheet_fields(meta: dict) -> dict:
    return {
        "kind": meta.get("kind", ""),
        "gaggle": meta.get("gaggle", "") + ("" if meta.get("gaggle_listed", True) else " (not in list)"),
        "title": meta.get("title", ""),
        "tune": meta.get("tune", ""),
        "songwriters": meta.get("songwriters", ""),
        "submitter_name": meta.get("submitter_name", ""),
        "submitter_email": meta.get("submitter_email", ""),
        "notes": meta.get("notes", ""),
    }


def handle(s3, sid: str, force: bool = False) -> str:
    """Process one submission. Returns its final status."""
    base = f"{PREFIX}{sid}/"
    meta = _get_json(s3, base + "ready.json")
    if meta is None:
        raise RuntimeError("no ready.json for this submission")
    state = _get_json(s3, base + "state.json") or {"attempts": 0}
    work = WORK / sid
    shutil.rmtree(work, ignore_errors=True)
    work.mkdir(parents=True)
    drive = drive_service()

    def finish(st: str, keep_in_r2: bool, card: Path | None = None, **fields) -> str:
        row = status.update(sid, drive=drive, status=st, **fields)
        # The Web Granny hears about every flag. A clean one is reported here
        # only when YouTube is off; otherwise youtube.py reports it with the link.
        if st == "flagged" or (st == "archived" and os.environ.get("UNCON_YOUTUBE_AUTO") != "1"):
            notify.report(st, sid, meta,
                          {"Status sheet": row.get("sheet"), "Drive folder": fields.get("drive_folder")},
                          problem=notify._one_line(status._cell(fields.get("flags", ""))) if st == "flagged" else "",
                          card=card, extra={"Length": fields.get("duration"), "Source video": fields.get("source")})
        if keep_in_r2:
            _put_json(s3, base + "state.json", {**state, "status": st,
                                                "at": datetime.now(timezone.utc).isoformat()})
        else:
            discard(s3, sid)
        shutil.rmtree(work, ignore_errors=True)
        log(f"{sid}: {st}" + (f" ({fields.get('flags') or fields.get('error')})"
                                if st in ("flagged", "failed") else ""))
        return st

    status.update(sid, drive=drive, status="received", **_sheet_fields(meta))
    source = meta.get("source") or {}

    # A link instead of a file: a human fetches it; the worker never does.
    if source.get("mode") == "link":
        return finish("flagged", True, source=source.get("link", ""),
                      flags="link: sent a link instead of a file; fetch it by hand")

    ext = source.get("extension", "mp4")
    original = work / f"original.{ext}"
    s3.download_file(BUCKET, base + "original", str(original))
    if original.stat().st_size != source.get("size"):
        raise RuntimeError("downloaded size does not match the upload")
    sha = _sha256(original)

    # "We got it", once per submission however many times it is retried.
    if not force and _get_json(s3, base + "notified.json") is None:
        sent = notify.submitter_received(meta)
        _put_json(s3, base + "notified.json", {"submitter": sent,
                                               "at": datetime.now(timezone.utc).isoformat()})

    twin = find_original_by_hash(sha, drive)
    if twin and twin != sid:
        return finish("flagged", False, flags=f"duplicate: the same file as {twin}")

    cover = None
    if meta.get("cover"):
        cover = work / f"cover.{meta['cover'].get('extension', 'jpg')}"
        s3.download_file(BUCKET, base + "cover", str(cover))

    out = work / "out"
    res = process(original, out, meta["kind"], meta.get("gaggle", ""), meta.get("title", ""),
                  meta.get("tune", ""), force=force, who=meta.get("gaggle_display", ""))

    # Everything a human needs later, minus private contact details.
    public = {k: v for k, v in meta.items() if k not in ("submitter_name", "submitter_email", "notes")}
    res.update({"submission": public, "original_sha256": sha, "youtube": youtube_text(meta)})
    res["source"] = source.get("filename", "")
    if "probe" in res:
        res["probe"]["path"] = source.get("filename", "")
    report = out / "report.json"
    report.write_text(json.dumps(res, indent=2, ensure_ascii=False))

    probe = res.get("probe") or {}
    described = ""
    if probe:
        described = f"{probe['display_width']}x{probe['display_height']} {probe['orientation']}"
        if probe.get("hdr") not in (None, "sdr"):
            described += f", {probe['hdr'].upper()} HDR"
    common = {"duration": _length(probe["duration"]) if probe else "", "source": described}

    if res["status"] == "failed":
        raise RuntimeError(res.get("error", "processing failed"))

    files = {"original": original, "report": report, "cover": cover}
    if res["status"] == "processed":
        files.update({"final": out / "final.mp4", "card": out / "card.png"})
    done = archive(sid, meta["kind"], meta.get("gaggle", ""), meta.get("title", ""),
                   files, svc=drive, original_sha256=sha)

    if res["status"] == "flagged":
        return finish("flagged", True, flags=res.get("flags", []), drive_folder=done["folder"], **common)
    return finish("archived", False, card=out / "card.png", flags=res.get("flags", []), error="",
                  drive_folder=done["folder"], **common)


def turn(sid: str, direction: str) -> str:
    """Re-make a submission's final from its archived original, turned a
    quarter turn. For footage shot sideways with the phone's rotation locked.
    Works from Drive, so the upload no longer needs to be in R2."""
    drive = drive_service()
    work = WORK / sid
    shutil.rmtree(work, ignore_errors=True)
    work.mkdir(parents=True)
    try:
        old = fetch(sid, "report", work, drive)
        original = fetch(sid, "original", work, drive)
        if not old or not original:
            raise RuntimeError("no archived original and report for this submission")
        previous = json.loads(old.read_text())
        meta = previous["submission"]
        out = work / "out"
        res = process(original, out, meta["kind"], meta.get("gaggle", ""), meta.get("title", ""),
                      meta.get("tune", ""), force=True, who=meta.get("gaggle_display", ""),
                      turn=direction)
        if res["status"] != "processed":
            raise RuntimeError(res.get("error", "processing failed"))
        for key in ("submission", "original_sha256", "youtube"):
            res[key] = previous.get(key)
        res["source"] = previous.get("source", "")
        res["probe"]["path"] = res["source"]
        report = out / "report.json"
        report.write_text(json.dumps(res, indent=2, ensure_ascii=False))
        done = archive(sid, meta["kind"], meta.get("gaggle", ""), meta.get("title", ""),
                       {"final": out / "final.mp4", "card": out / "card.png", "report": report},
                       svc=drive)
        status.update(sid, drive=drive, status="archived", error="",
                      flags=f"turned {direction} by hand", drive_folder=done["folder"])
        log(f"{sid}: turned {direction} and re-archived")
        return "archived"
    finally:
        shutil.rmtree(work, ignore_errors=True)


def attempt(s3, sid: str, force: bool = False) -> str | None:
    """handle() with failure bookkeeping. None = skipped."""
    base = f"{PREFIX}{sid}/"
    state = _get_json(s3, base + "state.json") or {"attempts": 0}
    if not force:
        if state.get("status") == "flagged":
            return None
        if state.get("status") == "failed" and state.get("attempts", 0) >= MAX_ATTEMPTS:
            return None
    try:
        return handle(s3, sid, force)
    except Exception as e:  # noqa: BLE001 - one bad video must not stop the rest
        state = {"attempts": state.get("attempts", 0) + 1, "status": "failed",
                 "error": str(e)[-800:], "at": datetime.now(timezone.utc).isoformat()}
        _put_json(s3, base + "state.json", state)
        log(f"{sid}: failed (try {state['attempts']} of {MAX_ATTEMPTS}): {e}")
        traceback.print_exc()
        try:
            status.update(sid, status="failed",
                          error=f"try {state['attempts']} of {MAX_ATTEMPTS}: {str(e)[-400:]}")
        except Exception:  # noqa: BLE001
            log(f"{sid}: could not write the failure to the sheet")
        if state["attempts"] >= MAX_ATTEMPTS:
            notify.report("failed", sid, _get_json(s3, base + "ready.json") or {},
                          problem=f"gave up after {MAX_ATTEMPTS} tries: {str(e)[-400:]}")
        shutil.rmtree(WORK / sid, ignore_errors=True)
        return "failed"


def sweep(s3) -> int:
    count = 0
    for sid in waiting(s3):
        if attempt(s3, sid) is not None:
            count += 1
    if os.environ.get("UNCON_YOUTUBE_AUTO") == "1":
        try:
            import youtube
            for r in youtube.upload_pending():
                log(f"{r['submission']}: YouTube {r['action']} {r.get('url') or r.get('error', '')}")
        except Exception as e:  # noqa: BLE001 - archiving must not depend on YouTube
            log(f"YouTube step failed: {e}")
    hub_step()
    return count


_hub_backup_day = ""


def hub_step() -> None:
    """Tell the committee's planning page what has arrived, and back it up once a day."""
    global _hub_backup_day
    try:
        import hub
        import status
        if not hub.available():
            return
        sent = hub.report(status.rows())
        if sent != "unchanged":
            log(f"planning hub: videos {sent}")
        noticed = hub.memory_notices(WORK / "memories-seen.json")
        if noticed != "unchanged":
            log(f"memories page: {noticed}")
        day = time.strftime("%Y-%m-%d", time.gmtime())
        if day != _hub_backup_day:
            result = hub.backup()
            log(f"planning hub: backup {result}")
            if not result.startswith("failed"):
                _hub_backup_day = day
    except Exception as e:  # noqa: BLE001 - videos must not depend on the planning page
        log(f"planning hub step failed: {e}")


def main() -> int:
    ap = argparse.ArgumentParser(description="UnCon video worker")
    g = ap.add_mutually_exclusive_group()
    g.add_argument("--once", action="store_true")
    g.add_argument("--list", action="store_true")
    g.add_argument("--force", metavar="ID")
    g.add_argument("--retry", metavar="ID")
    g.add_argument("--discard", metavar="ID")
    g.add_argument("--turn", nargs=2, metavar=("ID", "left|right"))
    a = ap.parse_args()
    if a.turn:
        if a.turn[1] not in ("left", "right"):
            ap.error("--turn needs left or right")
        print(turn(*a.turn))
        return 0
    s3 = r2()

    if a.list:
        for sid in waiting(s3):
            st = _get_json(s3, f"{PREFIX}{sid}/state.json") or {}
            meta = _get_json(s3, f"{PREFIX}{sid}/ready.json") or {}
            print(f"{sid}  {st.get('status', 'waiting'):8}  {meta.get('gaggle', '')}: {meta.get('title', '')}")
        return 0
    if a.discard:
        print(f"deleted {discard(s3, a.discard)} objects for {a.discard}")
        return 0
    if a.force or a.retry:
        sid = a.force or a.retry
        if a.retry:
            s3.delete_object(Bucket=BUCKET, Key=f"{PREFIX}{sid}/state.json")
        result = attempt(s3, sid, force=bool(a.force))
        print(result)
        return 0 if result == "archived" else 1
    if a.once:
        log(f"handled {sweep(s3)} submission(s)")
        return 0

    log(f"worker started; polling {BUCKET} every {POLL}s")
    while True:
        try:
            sweep(s3)
        except Exception as e:  # noqa: BLE001 - keep the loop alive
            log(f"poll failed: {e}")
        time.sleep(POLL)


if __name__ == "__main__":
    sys.exit(main())
