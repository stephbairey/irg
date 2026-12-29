"""Client for the UnCon Planning Hub (the committee's planning page).

Three jobs for the worker, all best-effort (a hub problem never stops a video):
  report()          tells the hub what videos have arrived, for its Trackers tab
  backup()          saves the hub's whole database to Drive once a day
  memory_notices()  emails the Web Granny when a memory is added or changed on /uncon/memories/

Also used by the Web Granny's own tools to read and write the hub.

Needs the tools key in ~/.irg-uncon-hub-key (UNCON_HUB_KEY_FILE in Docker).
The submitter's name, email and private notes are never sent.
"""

from __future__ import annotations

import hashlib
import json
import os
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

URL = os.environ.get("UNCON_HUB_URL", "https://raginggrannies.org").rstrip("/")
KEY_FILE = Path(os.environ.get("UNCON_HUB_KEY_FILE", "~/.irg-uncon-hub-key")).expanduser()
VIDEO_FIELDS = ("kind", "gaggle", "title", "status", "duration", "flags", "received")

_last_report = ""


class HubError(Exception):
    pass


def available() -> bool:
    return KEY_FILE.is_file()


def call(path: str, body=None, timeout: int = 60) -> dict:
    key = KEY_FILE.read_text().strip()
    req = urllib.request.Request(
        URL + path, method="GET" if body is None else "POST",
        data=None if body is None else json.dumps(body).encode(),
        headers={"Authorization": "Key " + key, "Content-Type": "application/json",
                 "User-Agent": "irg-hub-tools"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as res:
            return json.loads(res.read())
    except urllib.error.HTTPError as e:
        try:
            data = json.loads(e.read() or b"{}")
        except ValueError:
            data = {}
        if data.get("conflict"):
            return data
        raise HubError(f"{e.code} {data.get('message', '')}".strip()) from e
    except (urllib.error.URLError, TimeoutError, OSError) as e:
        raise HubError(str(e)) from e


def state() -> dict:
    return call("/api/uncon/hub/state")


def write(table: str, action: str, actor, ref: str = "", via: str = "", **kw) -> dict:
    body = {"table": table, "action": action, "actor": actor, **kw}
    if ref:
        body["ref"] = ref
    if via:
        body["via"] = via
    return call("/api/uncon/hub/items", body)


def report(rows: list[dict]) -> str:
    """Send the status sheet's rows to the hub if anything changed. Never raises."""
    global _last_report
    if not available():
        return "no key"
    try:
        videos = [{"sid": r.get("submission_id", ""), **{f: r.get(f, "") for f in VIDEO_FIELDS}} for r in rows]
        digest = hashlib.sha256(json.dumps(videos, sort_keys=True).encode()).hexdigest()
        if digest == _last_report:
            return "unchanged"
        res = call("/api/uncon/hub/videos", {"videos": videos})
        _last_report = digest
        return f"sent {len(videos)}, {res.get('changed', 0)} changed"
    except Exception as e:  # noqa: BLE001
        return f"failed: {e}"


def backup(drive=None) -> str:
    """One dated JSON file a day in "Planning hub backups" in the archive's Drive folder. Never raises."""
    if not available():
        return "no key"
    try:
        from googleapiclient.http import MediaInMemoryUpload

        from archive import ROOT_NAME, _find, _folder, _retry, drive_service

        drive = drive or drive_service()
        day = datetime.now(timezone.utc).strftime("%Y-%m-%d")
        props = {"unconRole": "hub-backup", "unconRoot": ROOT_NAME, "unconDay": day}
        if _find(drive, props):
            return "already done today"
        data = json.dumps(call("/api/uncon/hub/export", timeout=120), indent=1).encode()
        root = _folder(drive, ROOT_NAME, {"unconRole": "root", "unconRoot": ROOT_NAME}, None)
        folder = _folder(drive, "Planning hub backups", {"unconRole": "hub-backups", "unconRoot": ROOT_NAME}, root)
        _retry(lambda: drive.files().create(
            body={"name": f"planning-hub-{day}.json", "parents": [folder], "appProperties": props},
            media_body=MediaInMemoryUpload(data, mimetype="application/json"), fields="id").execute())
        return f"saved planning-hub-{day}.json ({len(data) // 1024} KB)"
    except Exception as e:  # noqa: BLE001
        return f"failed: {e}"


def memory_notices(seen_file: Path) -> str:
    """Email the Web Granny about each memory added or changed on the Memories
    page since the last look. `seen_file` remembers what has been reported, so a
    restart does not send everything again. Never raises."""
    if not available():
        return "no key"
    try:
        import notify

        st = state()
        memories = st.get("memories", [])
        now = {str(m["id"]): m["updated_at"] for m in memories}
        if not seen_file.is_file():  # first run: note what is there, announce nothing
            seen_file.write_text(json.dumps(now))
            return f"first look, {len(now)} noted"
        seen = json.loads(seen_file.read_text() or "{}")
        fresh = [m for m in memories if seen.get(str(m["id"])) != m["updated_at"]]
        if not fresh:
            return "unchanged"
        if not notify.ENABLED:
            return f"{len(fresh)} waiting, email is off"
        grannies = {g["id"]: g["name"] for g in st.get("memorial", [])}
        sent = 0
        for m in sorted(fresh, key=lambda m: m["updated_at"]):
            who = grannies.get(m["memorial_id"], "a granny")
            edited = str(m["id"]) in seen
            subject = (f"A memory of {who} was changed by {m['name']}" if edited
                       else f"New memory of {who} from {m['name']}")
            text = (f"{m['name']} {'changed a memory' if edited else 'left a memory'} of {who} on the Memories page.\n\n"
                    f"{m['text']}\n\n"
                    f"See it, or edit it: {URL}/uncon/memories/#granny-{m['memorial_id']}\n")
            if notify.send(notify.NOTIFY_TO, subject, text):
                seen[str(m["id"])] = m["updated_at"]
                sent += 1
        seen_file.write_text(json.dumps(seen))
        return f"{sent} of {len(fresh)} sent"
    except Exception as e:  # noqa: BLE001
        return f"failed: {e}"
