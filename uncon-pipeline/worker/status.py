"""Submission status log in a Google Sheet.

Step 8 (logging half) of the UnCon video pipeline. One row per submission in
"UnCon 2027 Video Submissions", kept in the archive's root Drive folder. The
worker calls update() at each stage; a row is found by submission id and only
the fields passed are changed, so retries never add a second row.

Statuses: received, flagged, processed, archived, uploaded, failed.

Usage:
    python3 status.py <submission-id> status=processed gaggle="Santa Fe" ...
"""

from __future__ import annotations

import json
import sys
from datetime import datetime, timezone

from googleapiclient.discovery import build

from archive import ROOT_NAME, _find, _folder, _retry, drive_service
from google_auth import load_credentials

SHEET_NAME = "UnCon 2027 Video Submissions"
SHEET_MIME = "application/vnd.google-apps.spreadsheet"
TAB = "Submissions"
STATUSES = ("received", "flagged", "processed", "archived", "uploaded", "failed")

# Column order in the sheet. Keys are what callers pass to update().
COLUMNS = [
    ("submission_id", "Submission ID"),
    ("received", "Received (UTC)"),
    ("status", "Status"),
    ("kind", "Kind"),
    ("gaggle", "Gaggle"),
    ("title", "Title"),
    ("tune", "Tune"),
    ("songwriters", "Songwriters"),
    ("submitter_name", "Submitter"),
    ("submitter_email", "Submitter email"),
    ("duration", "Length"),
    ("source", "Source video"),
    ("flags", "Flags"),
    ("drive_folder", "Drive folder"),
    ("youtube_url", "YouTube"),
    ("claims", "Copyright claims"),
    ("error", "Error"),
    ("notes", "Submitter notes"),
    ("updated", "Updated (UTC)"),
]
KEYS = [k for k, _ in COLUMNS]
LAST_COL = chr(ord("A") + len(COLUMNS) - 1)


def _now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M")


def _cell(value) -> str:
    """Plain text. Rows are written with valueInputOption=RAW, so a value
    starting with = is stored as text and never run as a formula."""
    if isinstance(value, (list, tuple)):
        value = "; ".join(str(v) for v in value)
    return "" if value is None else str(value)


def sheets_service():
    return build("sheets", "v4", credentials=load_credentials(), cache_discovery=False)


def sheet_id(drive=None, sheets=None) -> str:
    """Find the status sheet, creating it (with headers) on first use."""
    drive = drive or drive_service()
    props = {"unconRole": "status", "unconRoot": ROOT_NAME}
    found = _find(drive, props)
    if found:
        return found["id"]
    root = _folder(drive, ROOT_NAME, {"unconRole": "root", "unconRoot": ROOT_NAME}, None)
    sid = _retry(lambda: drive.files().create(
        body={"name": SHEET_NAME, "mimeType": SHEET_MIME, "parents": [root], "appProperties": props},
        fields="id",
    ).execute())["id"]

    sheets = sheets or sheets_service()
    meta = _retry(lambda: sheets.spreadsheets().get(
        spreadsheetId=sid, fields="sheets.properties").execute())
    gid = meta["sheets"][0]["properties"]["sheetId"]
    _retry(lambda: sheets.spreadsheets().batchUpdate(spreadsheetId=sid, body={"requests": [
        {"updateSheetProperties": {
            "properties": {"sheetId": gid, "title": TAB, "gridProperties": {"frozenRowCount": 1}},
            "fields": "title,gridProperties.frozenRowCount"}},
        {"repeatCell": {
            "range": {"sheetId": gid, "startRowIndex": 0, "endRowIndex": 1},
            "cell": {"userEnteredFormat": {"textFormat": {"bold": True}}},
            "fields": "userEnteredFormat.textFormat.bold"}},
    ]}).execute())
    _retry(lambda: sheets.spreadsheets().values().update(
        spreadsheetId=sid, range=f"{TAB}!A1", valueInputOption="RAW",
        body={"values": [[label for _, label in COLUMNS]]}).execute())
    return sid


def update(submission_id: str, drive=None, sheets=None, **fields) -> dict:
    """Create or update the row for one submission. Returns the full row."""
    unknown = set(fields) - set(KEYS)
    if unknown:
        raise ValueError(f"unknown status fields: {sorted(unknown)}")
    if "status" in fields and fields["status"] not in STATUSES:
        raise ValueError(f"unknown status {fields['status']!r}")

    sheets = sheets or sheets_service()
    sid = sheet_id(drive, sheets)
    rows = _retry(lambda: sheets.spreadsheets().values().get(
        spreadsheetId=sid, range=f"{TAB}!A2:{LAST_COL}").execute()).get("values", [])

    index = next((i for i, r in enumerate(rows) if r and r[0] == submission_id), None)
    row = dict(zip(KEYS, (rows[index] + [""] * len(KEYS))[: len(KEYS)])) if index is not None else {}
    row.setdefault("received", _now())
    row.update({k: _cell(v) for k, v in fields.items()})
    row["submission_id"] = submission_id
    row["updated"] = _now()
    values = [[row.get(k, "") for k in KEYS]]

    if index is None:
        _retry(lambda: sheets.spreadsheets().values().append(
            spreadsheetId=sid, range=f"{TAB}!A1", valueInputOption="RAW",
            insertDataOption="INSERT_ROWS", body={"values": values}).execute())
    else:
        n = index + 2
        _retry(lambda: sheets.spreadsheets().values().update(
            spreadsheetId=sid, range=f"{TAB}!A{n}:{LAST_COL}{n}", valueInputOption="RAW",
            body={"values": values}).execute())
    row["sheet"] = f"https://docs.google.com/spreadsheets/d/{sid}"
    return row


def rows(drive=None, sheets=None) -> list[dict]:
    """Every row of the sheet, as dicts keyed like update()'s fields."""
    sheets = sheets or sheets_service()
    sid = sheet_id(drive, sheets)
    got = _retry(lambda: sheets.spreadsheets().values().get(
        spreadsheetId=sid, range=f"{TAB}!A2:{LAST_COL}").execute()).get("values", [])
    return [dict(zip(KEYS, (r + [""] * len(KEYS))[: len(KEYS)])) for r in got if r and r[0]]


def main() -> int:
    if len(sys.argv) < 3 or any("=" not in a for a in sys.argv[2:]):
        print(__doc__)
        return 1
    fields = dict(a.split("=", 1) for a in sys.argv[2:])
    print(json.dumps(update(sys.argv[1], **fields), indent=2, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
