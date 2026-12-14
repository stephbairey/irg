"""YouTube upload for archived submissions (step 7 of the UnCon pipeline).

Takes a submission's final.mp4 and report.json from the Drive archive, uploads
the video to the IRG channel as PRIVATE, adds it to the playlist for its kind,
sets the title card as the thumbnail, and writes the link
to the status sheet. Nothing here makes a video public, deletes a video or
changes channel settings.

    python3 youtube.py --whoami            which channel the saved sign-in is
                                           for, and its playlists
    python3 youtube.py --make-playlists    create any missing UnCon playlists
                                           (private)
    python3 youtube.py --show ID           print what would be sent; uploads
                                           nothing and needs no YouTube sign-in
    python3 youtube.py --upload ID         upload one archived submission
    python3 youtube.py --upload all        upload every row marked "archived"
    python3 youtube.py --again ID          upload a fresh copy after the final
                                           was re-made (the old video stays on
                                           YouTube until deleted in Studio)
    python3 youtube.py --check             re-read each uploaded video's state
                                           into the sheet's claims column

Safe to repeat: the video id is recorded on the archived final in Drive, so a
second run finds it and uploads nothing. If a run dies between YouTube
accepting the video and that record being written, the next run looks for the
video on the channel by its tag before uploading.

Never sends the submitter's name or email: the text comes from report.json,
which does not hold them, and an upload is refused if an email address has
found its way into the title or description.

Settings (environment):
    UNCON_YOUTUBE_CHANNEL   id of the channel uploads must go to. Defaults to
                            the IRG channel. Uploads are refused if the saved
                            sign-in is for any other channel.
    UNCON_YOUTUBE_TOKEN     saved YouTube sign-in (see google_auth.py)
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import sys
import tempfile
from pathlib import Path

from googleapiclient.discovery import build
from googleapiclient.errors import HttpError
from googleapiclient.http import MediaFileUpload

import notify
import status
from archive import CHUNK, _retry, _send, drive_service, fetch, file_info, mark
from card import EVENT, KIND_LABEL
from google_auth import load_credentials

# The International Raging Grannies channel (@international-raging-grannies).
EXPECTED_CHANNEL = os.environ.get("UNCON_YOUTUBE_CHANNEL", "UCIU4NnspYj-4hPg9Ly29wTg").strip()
CATEGORY = "29"  # Nonprofits & Activism
SCOPES_NEEDED = {"https://www.googleapis.com/auth/youtube.upload",
                 "https://www.googleapis.com/auth/youtube"}
QUOTA_REASONS = {"quotaExceeded", "uploadLimitExceeded", "dailyLimitExceeded",
                 "rateLimitExceeded", "userRateLimitExceeded"}
EMAIL = re.compile(r"[\w.+-]+@[\w-]+\.[\w.-]+")
THUMB_MAX = 2 * 1024 * 1024  # YouTube's limit for a custom thumbnail


class YouTubeError(RuntimeError):
    pass


class QuotaError(YouTubeError):
    """Today's allowance is used up. Try again tomorrow; nothing is lost."""


def playlist_title(kind: str) -> str:
    return f"{EVENT} {KIND_LABEL[kind]}"


def tag_for(submission_id: str) -> str:
    return f"uncon-{submission_id}"


def watch_url(video_id: str) -> str:
    return f"https://youtu.be/{video_id}"


def _reason(e: HttpError) -> str:
    try:
        return json.loads(e.content)["error"]["errors"][0]["reason"]
    except Exception:  # noqa: BLE001
        return ""


def _call(request_factory):
    """Run a YouTube request; turn an out-of-quota answer into QuotaError."""
    try:
        return _retry(lambda: request_factory().execute())
    except HttpError as e:
        if _reason(e) in QUOTA_REASONS:
            raise QuotaError(f"YouTube allowance used up for today ({_reason(e)})") from e
        raise


class Channel:
    """The YouTube calls the uploader makes, and nothing else."""

    def __init__(self, yt=None):
        if yt is None:
            try:
                creds = load_credentials(youtube=True)
            except FileNotFoundError:
                creds = None
            if creds is None or not SCOPES_NEEDED <= set(creds.scopes or []):
                raise YouTubeError("there is no saved YouTube sign-in; "
                                   "run: python google_auth.py --youtube")
            yt = build("youtube", "v3", credentials=creds, cache_discovery=False)
        self.yt = yt

    def whoami(self) -> dict:
        items = _call(lambda: self.yt.channels().list(
            part="snippet,contentDetails", mine=True)).get("items", [])
        if not items:
            raise YouTubeError("the saved Google sign-in has no YouTube channel")
        c = items[0]
        return {"id": c["id"], "title": c["snippet"]["title"],
                "uploads": c["contentDetails"]["relatedPlaylists"]["uploads"]}

    def playlists(self) -> dict[str, str]:
        """{lower-cased title: playlist id} for the channel's own playlists."""
        found, token = {}, None
        while True:
            page = _call(lambda: self.yt.playlists().list(
                part="snippet", mine=True, maxResults=50, pageToken=token))
            for p in page.get("items", []):
                found.setdefault(p["snippet"]["title"].strip().lower(), p["id"])
            token = page.get("nextPageToken")
            if not token:
                return found

    def make_playlist(self, title: str) -> str:
        return _call(lambda: self.yt.playlists().insert(part="snippet,status", body={
            "snippet": {"title": title},
            "status": {"privacyStatus": "private"},
        }))["id"]

    def insert_video(self, path: Path, body: dict) -> str:
        media = MediaFileUpload(str(path), mimetype="video/mp4", resumable=True, chunksize=CHUNK)
        request = self.yt.videos().insert(
            part=",".join(body), body=body, media_body=media, notifySubscribers=False)
        try:
            return _send(request)["id"]
        except HttpError as e:
            if _reason(e) in QUOTA_REASONS:
                raise QuotaError(f"YouTube allowance used up for today ({_reason(e)})") from e
            raise

    def find_by_tag(self, tag: str, uploads: str, pages: int = 4) -> str | None:
        """Look through the channel's most recent uploads for one with this tag."""
        token = None
        for _ in range(pages):
            page = _call(lambda: self.yt.playlistItems().list(
                part="contentDetails", playlistId=uploads, maxResults=50, pageToken=token))
            ids = [i["contentDetails"]["videoId"] for i in page.get("items", [])]
            if ids:
                vids = _call(lambda: self.yt.videos().list(part="snippet", id=",".join(ids)))
                for v in vids.get("items", []):
                    if tag in (v["snippet"].get("tags") or []):
                        return v["id"]
            token = page.get("nextPageToken")
            if not token:
                break
        return None

    def in_playlist(self, playlist: str, video_id: str) -> bool:
        return bool(_call(lambda: self.yt.playlistItems().list(
            part="id", playlistId=playlist, videoId=video_id, maxResults=1)).get("items"))

    def add_to_playlist(self, playlist: str, video_id: str) -> None:
        _call(lambda: self.yt.playlistItems().insert(part="snippet", body={"snippet": {
            "playlistId": playlist,
            "resourceId": {"kind": "youtube#video", "videoId": video_id}}}))

    def set_thumbnail(self, video_id: str, jpeg: Path) -> None:
        _call(lambda: self.yt.thumbnails().set(
            videoId=video_id, media_body=MediaFileUpload(str(jpeg), mimetype="image/jpeg")))

    def state(self, video_id: str) -> dict | None:
        items = _call(lambda: self.yt.videos().list(
            part="status,contentDetails", id=video_id)).get("items", [])
        return items[0] if items else None


def video_body(submission_id: str, report: dict) -> dict:
    """What videos.insert is sent. Raises if the text is unusable."""
    text = report.get("youtube") or {}
    sub = report.get("submission") or {}
    title, description = text.get("title", "").strip(), text.get("description", "")
    if not title:
        raise YouTubeError("report.json has no YouTube title")
    for label, value in (("title", title), ("description", description)):
        found = EMAIL.search(value)
        if found:
            raise YouTubeError(f"the {label} contains an email address ({found.group(0)}); "
                               "nothing was uploaded. Upload this one by hand.")
    who = re.sub(r"[<>,]", " ", sub.get("gaggle_display") or sub.get("gaggle") or "")
    tags = ["Raging Grannies", EVENT, " ".join(who.split()), tag_for(submission_id)]
    return {
        "snippet": {"title": title, "description": description,
                    "tags": [t for t in tags if t], "categoryId": CATEGORY},
        # Every one of these is stated, never left to a default: a video with
        # no privacyStatus is public.
        "status": {"privacyStatus": "private", "selfDeclaredMadeForKids": False,
                   "embeddable": True, "license": "youtube", "containsSyntheticMedia": False},
        "paidProductPlacementDetails": {"hasPaidProductPlacement": False},
    }


def _thumbnail(cover: Path, dest: Path) -> Path | None:
    """The picture as a JPEG YouTube accepts (1280 wide, under 2 MB), or None."""
    from PIL import Image, ImageOps

    try:
        img = ImageOps.exif_transpose(Image.open(cover)).convert("RGB")
    except Exception:  # noqa: BLE001 - HEIC and friends
        return None
    img.thumbnail((1280, 1280))
    for quality in (90, 80, 70, 60):
        img.save(dest, "JPEG", quality=quality)
        if dest.stat().st_size <= THUMB_MAX:
            return dest
    return None


def _check_channel(channel) -> dict:
    me = channel.whoami()
    if not EXPECTED_CHANNEL:
        raise YouTubeError("UNCON_YOUTUBE_CHANNEL is not set. The saved sign-in is for "
                           f"“{me['title']}” ({me['id']}); set it to that id once you have "
                           "confirmed it is the right channel.")
    if me["id"] != EXPECTED_CHANNEL:
        raise YouTubeError(f"the saved sign-in is for “{me['title']}” ({me['id']}), "
                           f"not the expected channel {EXPECTED_CHANNEL}; nothing was uploaded")
    return me


def show(submission_id: str, drive=None) -> dict:
    """What would be sent for this submission. Touches nothing."""
    drive = drive or drive_service()
    work = Path(tempfile.mkdtemp(prefix="uncon-yt-"))
    try:
        path = fetch(submission_id, "report", work, drive)
        if not path:
            raise YouTubeError("no archived report for this submission")
        report = json.loads(path.read_text())
    finally:
        shutil.rmtree(work, ignore_errors=True)
    final = file_info(submission_id, "final", drive)
    return {"submission": submission_id,
            "playlist": playlist_title(report["submission"]["kind"]),
            "already_on_youtube": ((final or {}).get("appProperties") or {}).get("unconYoutubeId"),
            "has_final": bool(final),
            "has_card": bool(file_info(submission_id, "card", drive)),
            "body": video_body(submission_id, report)}


def upload(submission_id: str, channel=None, drive=None, again: bool = False,
           me: dict | None = None, playlists: dict | None = None) -> dict:
    """Upload one archived submission. Returns {video_id, url, action, notes}."""
    drive = drive or drive_service()
    final = file_info(submission_id, "final", drive)
    if not final:
        raise YouTubeError("no archived final video for this submission")
    props = final.get("appProperties") or {}
    work = Path(tempfile.mkdtemp(prefix="uncon-yt-"))
    notes: list[str] = []
    try:
        report_path = fetch(submission_id, "report", work, drive)
        if not report_path:
            raise YouTubeError("no archived report for this submission")
        report = json.loads(report_path.read_text())
        body = video_body(submission_id, report)
        kind = report["submission"]["kind"]

        channel = channel or Channel()
        me = me or _check_channel(channel)
        playlists = playlists if playlists is not None else channel.playlists()
        playlist = playlists.get(playlist_title(kind).lower())
        if not playlist:
            raise YouTubeError(f"the channel has no playlist called “{playlist_title(kind)}”; "
                               "create it (python youtube.py --make-playlists) and try again")

        video_id, action, replaced = props.get("unconYoutubeId"), "already uploaded", None
        if video_id and again:
            replaced, video_id = video_id, None
        elif video_id and props.get("unconYoutubeMd5") != final.get("md5Checksum"):
            raise YouTubeError(
                f"the final was re-made after it was uploaded as {watch_url(video_id)}. "
                "YouTube cannot swap a video's file. To upload the new one, run --again "
                "with this id, then delete the old video in YouTube Studio.")
        if not video_id and not again and props.get("unconYoutubeState") == "uploading":
            # An earlier run may have got the video onto YouTube and then died.
            video_id = channel.find_by_tag(tag_for(submission_id), me["uploads"])
            if video_id:
                action = "found on channel"
        if not video_id:
            mark(final["id"], {"unconYoutubeState": "uploading"}, drive)
            video = fetch(submission_id, "final", work, drive)
            video_id = channel.insert_video(video, body)
            action = "uploaded"
        mark(final["id"], {"unconYoutubeId": video_id, "unconYoutubeState": "done",
                           "unconYoutubeMd5": final.get("md5Checksum", "")}, drive)

        if not channel.in_playlist(playlist, video_id):
            channel.add_to_playlist(playlist, video_id)

        # The title card is the thumbnail. Set once, and again if the card
        # is re-made; a failure here never fails the upload.
        card = file_info(submission_id, "card", drive)
        if card and (props.get("unconYoutubeThumb") != f"{video_id}:{card.get('md5Checksum')}"
                     or action == "uploaded"):
            jpeg = _thumbnail(fetch(submission_id, "card", work, drive), work / "thumbnail.jpg")
            try:
                if not jpeg:
                    raise YouTubeError("the card could not be turned into a JPEG")
                channel.set_thumbnail(video_id, jpeg)
                mark(final["id"], {"unconYoutubeThumb": f"{video_id}:{card.get('md5Checksum')}"}, drive)
                thumb = "set"
            except QuotaError:
                raise
            except Exception as e:  # noqa: BLE001
                thumb = "failed"
                if isinstance(e, HttpError) and e.resp.status == 403:
                    notes.append("thumbnail not set: the channel is not allowed custom thumbnails "
                                 "yet (verify it at youtube.com/verify, then run the upload again)")
                else:
                    notes.append(f"thumbnail not set: {str(e)[:200]}")
        else:
            thumb = "unchanged" if card else "no card archived"
        if replaced:
            notes.append(f"replaces {watch_url(replaced)}; delete that one in YouTube Studio")

        fields = {"status": "uploaded", "youtube_url": watch_url(video_id), "error": ""}
        if notes:
            fields["claims"] = "; ".join(notes)
        row = status.update(submission_id, drive=drive, **fields)
        if action != "already uploaded":
            # The Web Granny's report: form details come from the sheet row
            # (the report file leaves out the submitter), the rest from the report.
            card_path = fetch(submission_id, "card", work, drive) if card else None
            notify.report("uploaded", submission_id, {**report.get("submission", {}), **{
                k: row.get(k, "") for k in ("submitter_name", "submitter_email", "notes")}},
                {"YouTube": watch_url(video_id), "Status sheet": row.get("sheet"),
                 "Drive folder": row.get("drive_folder")},
                problem="; ".join(notes), card=card_path,
                extra={"YouTube title": body["snippet"]["title"], "Playlist": playlist_title(kind),
                       "Length": row.get("duration"), "Source video": row.get("source")})
        return {"submission": submission_id, "video_id": video_id,
                "url": watch_url(video_id), "action": action, "thumbnail": thumb, "notes": notes}
    finally:
        shutil.rmtree(work, ignore_errors=True)


def upload_pending(channel=None, drive=None) -> list[dict]:
    """Upload every submission whose sheet row says "archived". Stops for the
    day when YouTube says the allowance is used up."""
    drive = drive or drive_service()
    waiting = {r["submission_id"]: r for r in status.rows(drive) if r["status"] == "archived"}
    pending = list(waiting)
    if not pending:
        return []
    channel = channel or Channel()
    me = _check_channel(channel)
    playlists = channel.playlists()
    results = []
    for sid in pending:
        try:
            results.append(upload(sid, channel, drive, me=me, playlists=playlists))
        except QuotaError as e:
            results.append({"submission": sid, "action": "stopped", "error": str(e)})
            break
        except Exception as e:  # noqa: BLE001 - one bad video must not stop the rest
            results.append({"submission": sid, "action": "failed", "error": str(e)[-400:]})
            message = f"YouTube: {str(e)[-400:]}"
            try:
                # Stays "archived" so the next run tries again.
                row = status.update(sid, drive=drive, error=message)
                # Mailed once per problem, not on every retry of the same one.
                if waiting[sid].get("error") != message:
                    notify.report("youtube_failed", sid, row,
                                  {"Status sheet": row.get("sheet"), "Drive folder": row.get("drive_folder")},
                                  problem=str(e)[-400:])
            except Exception:  # noqa: BLE001
                pass
    return results


def describe_state(video: dict | None) -> str:
    """One line for the sheet about what YouTube says of a video. The API does
    not report Content ID claims as such; this is what it does expose."""
    if video is None:
        return "not found on YouTube (deleted?)"
    st, parts = video.get("status", {}), []
    parts.append(f"{st.get('privacyStatus', '?')}, {st.get('uploadStatus', '?')}")
    if st.get("rejectionReason"):
        parts.append(f"REJECTED: {st['rejectionReason']}")
    if st.get("failureReason"):
        parts.append(f"FAILED: {st['failureReason']}")
    region = (video.get("contentDetails") or {}).get("regionRestriction") or {}
    if region.get("blocked"):
        parts.append("BLOCKED in " + ", ".join(sorted(region["blocked"])))
    if region.get("allowed") is not None:
        parts.append("viewable only in " + (", ".join(sorted(region["allowed"])) or "no country"))
    if (video.get("contentDetails") or {}).get("licensedContent"):
        parts.append("marked as licensed content")
    return "; ".join(parts)


def check(channel=None, drive=None) -> list[dict]:
    drive = drive or drive_service()
    channel = channel or Channel()
    out = []
    for row in status.rows(drive):
        if row["status"] != "uploaded" or not row["youtube_url"]:
            continue
        video_id = row["youtube_url"].rstrip("/").rsplit("/", 1)[-1]
        line = describe_state(channel.state(video_id))
        status.update(row["submission_id"], drive=drive, claims=line)
        out.append({"submission": row["submission_id"], "state": line})
    return out


def main() -> int:
    ap = argparse.ArgumentParser(description="UnCon YouTube upload")
    g = ap.add_mutually_exclusive_group(required=True)
    g.add_argument("--whoami", action="store_true")
    g.add_argument("--make-playlists", action="store_true")
    g.add_argument("--show", metavar="ID")
    g.add_argument("--upload", metavar="ID|all")
    g.add_argument("--again", metavar="ID")
    g.add_argument("--check", action="store_true")
    a = ap.parse_args()
    try:
        if a.show:
            out = show(a.show)
        elif a.whoami:
            ch = Channel()
            me, have = ch.whoami(), ch.playlists()
            out = {"channel": me["title"], "id": me["id"],
                   "expected": EXPECTED_CHANNEL or "(UNCON_YOUTUBE_CHANNEL not set)",
                   "playlists": {playlist_title(k): have.get(playlist_title(k).lower(), "MISSING")
                                 for k in KIND_LABEL}}
        elif a.make_playlists:
            ch = Channel()
            _check_channel(ch)
            have, out = ch.playlists(), {}
            for k in KIND_LABEL:
                t = playlist_title(k)
                out[t] = have.get(t.lower()) or ch.make_playlist(t)
        elif a.check:
            out = check()
        elif a.upload == "all":
            out = upload_pending()
        else:
            out = upload(a.upload or a.again, again=bool(a.again))
    except YouTubeError as e:
        print(json.dumps({"error": str(e)}, indent=2, ensure_ascii=False))
        return 2 if isinstance(e, QuotaError) else 1
    print(json.dumps(out, indent=2, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
