"""Archive a submission's files to Google Drive.

Step 6 of the UnCon video pipeline. Layout in the webgranny Drive:

    IRG UnCon 2027 Videos/
        Show and Tell/
            <submission id> <gaggle> - <title>/
                original.<ext>   the upload exactly as received
                final.mp4        card + normalized video
                card.png
                report.json

Idempotent: every file and folder carries the submission id and its role in
Drive appProperties. A retry finds what is already there; an identical file
is skipped, a changed one replaces the old content in place. Nothing is ever
uploaded twice. Uploads are resumable in chunks, with retries.

Usage:
    python3 archive.py <submission-id> --kind show_and_tell --gaggle "Santa Fe" \
        --title "Song" --original clip.mov --final final.mp4 [--card card.png] [--report report.json]
"""

from __future__ import annotations

import argparse
import hashlib
import json
import mimetypes
import os
import re
import sys
import time
from pathlib import Path

from googleapiclient.discovery import build
from googleapiclient.errors import HttpError
from googleapiclient.http import MediaFileUpload

from card import KIND_LABEL
from google_auth import load_credentials
from probe import KINDS

ROOT_NAME = os.environ.get("UNCON_DRIVE_ROOT", "IRG UnCon 2027 Videos")
FOLDER_MIME = "application/vnd.google-apps.folder"
CHUNK = 16 * 1024 * 1024
RETRIES = 6
RETRY_STATUS = {408, 429, 500, 502, 503, 504}
ROLES = ("original", "final", "card", "report", "cover")


class ArchiveError(RuntimeError):
    pass


def drive_service():
    return build("drive", "v3", credentials=load_credentials(), cache_discovery=False)


def _retry(call):
    """Run a Drive request, backing off on rate limits and server errors."""
    for attempt in range(RETRIES):
        try:
            return call()
        except HttpError as e:
            if e.resp.status not in RETRY_STATUS or attempt == RETRIES - 1:
                raise
        except (ConnectionError, TimeoutError, OSError):
            if attempt == RETRIES - 1:
                raise
        time.sleep(min(2 ** attempt, 60))


def _q(value: str) -> str:
    return value.replace("\\", "\\\\").replace("'", "\\'")


def _find(svc, props: dict, parent: str | None = None) -> dict | None:
    """The live file or folder carrying exactly these appProperties."""
    clauses = ["trashed = false"]
    clauses += [f"appProperties has {{ key='{_q(k)}' and value='{_q(v)}' }}" for k, v in props.items()]
    if parent:
        clauses.append(f"'{parent}' in parents")
    res = _retry(lambda: svc.files().list(
        q=" and ".join(clauses), spaces="drive", pageSize=10,
        fields="files(id,name,md5Checksum,size,webViewLink,createdTime)",
        orderBy="createdTime",
    ).execute())
    files = res.get("files", [])
    return files[0] if files else None


def _folder(svc, name: str, props: dict, parent: str | None) -> str:
    found = _find(svc, props, parent)
    if found:
        return found["id"]
    body = {"name": name, "mimeType": FOLDER_MIME, "appProperties": props}
    if parent:
        body["parents"] = [parent]
    return _retry(lambda: svc.files().create(body=body, fields="id").execute())["id"]


def _md5(path: Path) -> str:
    h = hashlib.md5()  # noqa: S324 - Drive's own checksum, not security
    with path.open("rb") as f:
        for block in iter(lambda: f.read(1024 * 1024), b""):
            h.update(block)
    return h.hexdigest()


def _send(request) -> dict:
    """Drive a resumable upload to completion, resuming after hiccups."""
    response, failures = None, 0
    while response is None:
        try:
            _, response = request.next_chunk()
            failures = 0
        except HttpError as e:
            if e.resp.status not in RETRY_STATUS:
                raise
            failures += 1
        except (ConnectionError, TimeoutError, OSError):
            failures += 1
        if failures:
            if failures >= RETRIES:
                raise ArchiveError("upload kept failing; giving up")
            time.sleep(min(2 ** failures, 60))
    return response


def _upload(svc, path: Path, name: str, props: dict, parent: str) -> dict:
    local_md5 = _md5(path)
    existing = _find(svc, props, parent)
    if existing and existing.get("md5Checksum") == local_md5:
        return {"id": existing["id"], "link": existing.get("webViewLink"), "action": "skipped"}

    mime = mimetypes.guess_type(name)[0] or "application/octet-stream"
    media = MediaFileUpload(str(path), mimetype=mime, resumable=True, chunksize=CHUNK)
    fields = "id,md5Checksum,webViewLink"
    if existing:  # same submission, new content: replace in place
        req = svc.files().update(fileId=existing["id"], media_body=media, fields=fields)
        action = "replaced"
    else:
        body = {"name": name, "parents": [parent], "appProperties": props}
        req = svc.files().create(body=body, media_body=media, fields=fields)
        action = "uploaded"
    done = _send(req)
    if done.get("md5Checksum") != local_md5:
        raise ArchiveError(f"{name}: Drive checksum does not match the local file")
    return {"id": done["id"], "link": done.get("webViewLink"), "action": action}


def _safe(text: str, limit: int = 60) -> str:
    text = re.sub(r'[\\/:*?"<>|\x00-\x1f]', " ", text)
    return " ".join(text.split())[:limit].strip()


def find_original_by_hash(sha256: str, svc=None) -> str | None:
    """Submission id that already archived an identical original, if any."""
    found = _find(svc or drive_service(), {"unconRole": "original", "unconSha": sha256})
    if not found:
        return None
    meta = _retry(lambda: (svc or drive_service()).files().get(
        fileId=found["id"], fields="appProperties").execute())
    return (meta.get("appProperties") or {}).get("unconSubmission")


def file_info(submission_id: str, role: str, svc=None) -> dict | None:
    """Id, checksum and appProperties of one archived file of a submission."""
    svc = svc or drive_service()
    found = _find(svc, {"unconSubmission": submission_id, "unconRole": role})
    if not found:
        return None
    return _retry(lambda: svc.files().get(
        fileId=found["id"], fields="id,name,md5Checksum,appProperties").execute())


def mark(file_id: str, props: dict, svc=None) -> None:
    """Add or change appProperties on an archived file (others are kept)."""
    svc = svc or drive_service()
    _retry(lambda: svc.files().update(
        fileId=file_id, body={"appProperties": props}, fields="id").execute())


def fetch(submission_id: str, role: str, dest_dir: str | Path, svc=None) -> Path | None:
    """Download one archived file of a submission (e.g. its original)."""
    from googleapiclient.http import MediaIoBaseDownload

    svc = svc or drive_service()
    found = _find(svc, {"unconSubmission": submission_id, "unconRole": role})
    if not found:
        return None
    dest = Path(dest_dir) / found["name"]
    with dest.open("wb") as f:
        dl = MediaIoBaseDownload(f, svc.files().get_media(fileId=found["id"]), chunksize=CHUNK)
        done = False
        while not done:
            _, done = _retry(dl.next_chunk)
    if _md5(dest) != found.get("md5Checksum"):
        raise ArchiveError(f"{found['name']}: download does not match Drive's checksum")
    return dest


def archive(submission_id: str, kind: str, gaggle: str, title: str,
            files: dict[str, str | Path | None], svc=None, original_sha256: str = "") -> dict:
    """Upload the given files ({role: path}) for one submission."""
    if kind not in KINDS:
        raise ValueError(f"unknown kind {kind!r}")
    if not re.fullmatch(r"[A-Za-z0-9_-]{6,64}", submission_id):
        raise ValueError("submission id must be 6-64 letters, digits, - or _")
    svc = svc or drive_service()

    root = _folder(svc, ROOT_NAME, {"unconRole": "root", "unconRoot": ROOT_NAME}, None)
    kind_dir = _folder(svc, KIND_LABEL[kind], {"unconRole": "kind", "unconKind": kind}, root)
    label = " - ".join(p for p in (_safe(gaggle), _safe(title)) if p)
    sub_dir = _folder(
        svc, f"{submission_id} {label}".strip(),
        {"unconRole": "submission", "unconSubmission": submission_id}, kind_dir,
    )

    out = {"submission": submission_id, "folder_id": sub_dir,
           "folder": f"https://drive.google.com/drive/folders/{sub_dir}", "files": {}}
    for role in ROLES:
        path = files.get(role)
        if not path:
            continue
        path = Path(path)
        if not path.is_file():
            raise ArchiveError(f"{role}: {path} does not exist")
        if role in ("original", "cover"):
            name = f"{role}{path.suffix.lower()}"
        else:
            name = {"final": "final.mp4", "card": "card.png", "report": "report.json"}[role]
        props = {"unconSubmission": submission_id, "unconRole": role}
        if role == "original" and original_sha256:
            props["unconSha"] = original_sha256  # lets a resubmission be spotted
        out["files"][role] = _upload(svc, path, name, props, sub_dir)
    return out


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("submission_id")
    ap.add_argument("--kind", choices=KINDS, default="show_and_tell")
    ap.add_argument("--gaggle", default="")
    ap.add_argument("--title", default="")
    for role in ROLES:
        ap.add_argument(f"--{role}")
    a = ap.parse_args()
    try:
        res = archive(a.submission_id, a.kind, a.gaggle, a.title,
                      {r: getattr(a, r) for r in ROLES})
    except Exception as e:  # noqa: BLE001 - CLI boundary
        print(json.dumps({"error": str(e)[-1000:]}, indent=2))
        return 1
    print(json.dumps(res, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
