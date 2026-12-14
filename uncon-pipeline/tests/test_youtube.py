"""Checks for the YouTube upload step. No network and no Google account: Drive,
the status sheet and YouTube are replaced with stand-ins, and the real request
code is run against canned HTTP answers.

    cd uncon-pipeline/worker
    uv run --with-requirements requirements.txt python ../tests/test_youtube.py
"""

from __future__ import annotations

import json
import os
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "worker"))
os.environ["UNCON_YOUTUBE_CHANNEL"] = "UCgood"

from googleapiclient.discovery import build  # noqa: E402
from googleapiclient.http import HttpMockSequence  # noqa: E402
from PIL import Image  # noqa: E402

import youtube  # noqa: E402
from templates import youtube_text  # noqa: E402

SID = "u27-20270101-abcdefghij"
META = {"kind": "show_and_tell", "gaggle": "Santa Fe", "gaggle_display": "Santa Fe Raging Grannies",
        "title": "no more pipelines", "tune": "Clementine", "songwriters": "Jo Wood",
        "description": "Sung at the capitol."}
PRIVATE = {"submitter_name": "Private Person", "submitter_email": "private.person@example.org"}


MAILS: list[dict] = []


class FakeArchive:
    """Stands in for the Drive archive of one or more submissions."""

    def __init__(self, tmp: Path, sids=(SID,), card=True, meta=None):
        self.tmp, self.files, self.marks = tmp, {}, []
        for sid in sids:
            m = {**(meta or META)}
            report = {"submission": m, "youtube": youtube_text({**m, **PRIVATE})}
            self.files[(sid, "report")] = json.dumps(report).encode()
            self.files[(sid, "final")] = b"video bytes " + sid.encode()
            if card:
                p = tmp / "c.png"
                Image.new("RGB", (1920, 1080), "purple").save(p)
                self.files[(sid, "card")] = p.read_bytes()
        self.props = {k: {} for k in self.files}
        self.md5 = {k: "md5-1" for k in self.files}

    def file_info(self, sid, role, svc=None):
        if (sid, role) not in self.files:
            return None
        return {"id": f"{sid}/{role}", "md5Checksum": self.md5[(sid, role)],
                "appProperties": dict(self.props[(sid, role)])}

    def mark(self, file_id, props, svc=None):
        sid, role = file_id.split("/")
        self.props[(sid, role)].update(props)
        self.marks.append(dict(props))

    def fetch(self, sid, role, dest, svc=None):
        if (sid, role) not in self.files:
            return None
        p = Path(dest) / {"report": "report.json", "final": "final.mp4", "card": "card.png"}[role]
        p.write_bytes(self.files[(sid, role)])
        return p


class FakeSheet:
    def __init__(self, sids=()):
        self.data = {s: {"submission_id": s, "status": "archived", "youtube_url": ""} for s in sids}

    def update(self, sid, drive=None, **fields):
        self.data.setdefault(sid, {"submission_id": sid}).update(fields)
        return {**self.data[sid], "sheet": "https://sheet.example"}

    def rows(self, drive=None):
        return [dict(r) for r in self.data.values()]


class FakeChannel:
    def __init__(self, channel_id="UCgood", quota_after=None, die_after_insert=False):
        self.id, self.inserted, self.playlist_items, self.thumbs = channel_id, [], [], []
        self.quota_after, self.die = quota_after, die_after_insert
        self.lists = {"uncon 2027 show and tell": "PLshow", "uncon 2027 memorial": "PLmem"}

    def whoami(self):
        return {"id": self.id, "title": "IRG", "uploads": "UUgood"}

    def playlists(self):
        return dict(self.lists)

    def insert_video(self, path, body):
        if self.quota_after is not None and len(self.inserted) >= self.quota_after:
            raise youtube.QuotaError("used up")
        vid = f"vid{len(self.inserted) + 1}"
        self.inserted.append({"id": vid, "body": body, "bytes": Path(path).read_bytes()})
        if self.die:
            raise ConnectionError("power cut")
        return vid

    def find_by_tag(self, tag, uploads):
        return next((v["id"] for v in self.inserted if tag in v["body"]["snippet"]["tags"]), None)

    def in_playlist(self, playlist, vid):
        return (playlist, vid) in self.playlist_items

    def add_to_playlist(self, playlist, vid):
        self.playlist_items.append((playlist, vid))

    def set_thumbnail(self, vid, jpeg):
        self.thumbs.append((vid, Path(jpeg).stat().st_size, Image.open(jpeg).size))


def setup(tmp, **kw):
    arch = FakeArchive(tmp, **kw)
    sheet = FakeSheet(kw.get("sids", (SID,)))
    youtube.file_info, youtube.mark, youtube.fetch = arch.file_info, arch.mark, arch.fetch
    youtube.status.update, youtube.status.rows = sheet.update, sheet.rows
    MAILS.clear()
    youtube.notify.report = lambda event, sid, meta, links=None, **kw: MAILS.append(
        {"event": event, "sid": sid, "meta": meta, "links": links or {}, **kw}) or True
    return arch, sheet


def expect_error(fn, text):
    try:
        fn()
    except youtube.YouTubeError as e:
        assert text in str(e), f"wrong error: {e}"
        return
    raise AssertionError(f"expected an error containing {text!r}")


def test_body(tmp):
    arch, _ = setup(tmp)
    body = youtube.show(SID, drive=object())["body"]
    assert body["status"]["privacyStatus"] == "private"
    assert body["status"]["selfDeclaredMadeForKids"] is False
    assert body["paidProductPlacementDetails"] == {"hasPaidProductPlacement": False}
    assert body["snippet"]["title"] == "Santa Fe Raging Grannies: No More Pipelines (UnCon 2027 Show and Tell)"
    assert youtube.tag_for(SID) in body["snippet"]["tags"]
    sent = json.dumps(body)
    assert "Private Person" not in sent and "example.org" not in sent


def test_upload_and_repeat(tmp):
    arch, sheet = setup(tmp)
    ch = FakeChannel()
    first = youtube.upload(SID, ch, drive=object())
    assert first["action"] == "uploaded" and first["video_id"] == "vid1"
    assert ch.inserted[0]["bytes"] == arch.files[(SID, "final")]
    assert ch.playlist_items == [("PLshow", "vid1")]
    assert len(ch.thumbs) == 1 and ch.thumbs[0][1] <= youtube.THUMB_MAX and ch.thumbs[0][2] == (1280, 720)
    assert sheet.data[SID]["status"] == "uploaded"
    assert sheet.data[SID]["youtube_url"] == "https://youtu.be/vid1"
    assert arch.marks[0] == {"unconYoutubeState": "uploading"}, "must be marked before the upload starts"
    assert [m["event"] for m in MAILS] == ["uploaded"]
    assert MAILS[0]["links"]["YouTube"] == "https://youtu.be/vid1" and MAILS[0]["card"].name == "card.png"

    second = youtube.upload(SID, ch, drive=object())
    assert second["action"] == "already uploaded" and second["video_id"] == "vid1"
    assert len(ch.inserted) == 1 and len(ch.playlist_items) == 1 and len(ch.thumbs) == 1
    assert second["thumbnail"] == "unchanged"
    assert len(MAILS) == 1, "a repeat run must not mail again"

    arch.md5[(SID, "card")] = "md5-new-card"  # card re-made: thumbnail follows, video does not
    third = youtube.upload(SID, ch, drive=object())
    assert third["thumbnail"] == "set" and len(ch.thumbs) == 2 and len(ch.inserted) == 1


def test_crash_after_insert(tmp):
    arch, sheet = setup(tmp)
    ch = FakeChannel(die_after_insert=True)
    try:
        youtube.upload(SID, ch, drive=object())
        raise AssertionError("should have failed")
    except ConnectionError:
        pass
    assert "unconYoutubeId" not in arch.props[(SID, "final")]
    ch.die = False
    again = youtube.upload(SID, ch, drive=object())
    assert again["action"] == "found on channel" and len(ch.inserted) == 1
    assert ch.playlist_items == [("PLshow", "vid1")]
    assert sheet.data[SID]["status"] == "uploaded"


def test_refusals(tmp):
    arch, sheet = setup(tmp)
    wrong = FakeChannel(channel_id="UCother")
    expect_error(lambda: youtube.upload(SID, wrong, drive=object()), "not the expected channel")
    assert not wrong.inserted

    ch = FakeChannel()
    ch.lists = {}
    expect_error(lambda: youtube.upload(SID, ch, drive=object()), "no playlist called")
    assert not ch.inserted and not arch.marks

    arch, _ = setup(tmp, meta={**META, "description": "Write to us at gaggle@example.com"})
    ch = FakeChannel()
    expect_error(lambda: youtube.upload(SID, ch, drive=object()), "email address")
    assert not ch.inserted

    arch, _ = setup(tmp)
    del arch.files[(SID, "final")]
    expect_error(lambda: youtube.upload(SID, FakeChannel(), drive=object()), "no archived final")


def test_remade_final(tmp):
    arch, sheet = setup(tmp)
    ch = FakeChannel()
    youtube.upload(SID, ch, drive=object())
    arch.md5[(SID, "final")] = "md5-2"  # e.g. after run.py --turn
    expect_error(lambda: youtube.upload(SID, ch, drive=object()), "re-made after")
    assert len(ch.inserted) == 1
    res = youtube.upload(SID, ch, drive=object(), again=True)
    assert res["video_id"] == "vid2" and "vid1" in res["notes"][0]
    assert arch.props[(SID, "final")]["unconYoutubeId"] == "vid2"
    assert youtube.upload(SID, ch, drive=object())["action"] == "already uploaded"


def test_pending_and_quota(tmp):
    sids = tuple(f"u27-20270101-aaaaaaaaa{i}" for i in range(4))
    arch, sheet = setup(tmp, sids=sids)
    sheet.data[sids[3]]["status"] = "flagged"
    ch = FakeChannel(quota_after=2)
    res = youtube.upload_pending(ch, drive=object())
    assert [r["action"] for r in res] == ["uploaded", "uploaded", "stopped"]
    assert [m["event"] for m in MAILS] == ["uploaded", "uploaded"], "running out of quota is not mailed"
    assert sheet.data[sids[2]]["status"] == "archived", "left for tomorrow"
    ch.quota_after = None
    res = youtube.upload_pending(ch, drive=object())
    assert [r["submission"] for r in res] == [sids[2]] and len(ch.inserted) == 3
    assert sheet.data[sids[3]]["status"] == "flagged"


def test_youtube_failure_mailed_once(tmp):
    arch, sheet = setup(tmp)
    ch = FakeChannel()
    ch.lists = {}  # no playlist: every try fails the same way
    for _ in range(3):
        res = youtube.upload_pending(ch, drive=object())
        assert res[0]["action"] == "failed"
    assert [m["event"] for m in MAILS] == ["youtube_failed"]
    assert sheet.data[SID]["status"] == "archived"


def test_real_requests(tmp):
    """The real Channel code against canned HTTP: the resumable upload, and a
    quota refusal."""
    video = tmp / "v.mp4"
    video.write_bytes(b"x" * 1000)
    arch, _ = setup(tmp)
    body = youtube.show(SID, drive=object())["body"]

    http = HttpMockSequence([
        ({"status": "200", "location": "https://upload.example/session"}, b""),
        ({"status": "200"}, json.dumps({"id": "realvid"}).encode()),
    ])
    ch = youtube.Channel(build("youtube", "v3", http=http, developerKey="x"))
    assert ch.insert_video(video, body) == "realvid"
    start = http.request_sequence[0]
    assert "uploadType=resumable" in start[0] and "notifySubscribers=false" in start[0]
    assert "part=snippet%2Cstatus%2CpaidProductPlacementDetails" in start[0]
    assert json.loads(start[2])["status"]["privacyStatus"] == "private"

    refusal = json.dumps({"error": {"code": 403, "errors": [{"reason": "quotaExceeded"}]}}).encode()
    http = HttpMockSequence([({"status": "403", "content-type": "application/json"}, refusal)])
    ch = youtube.Channel(build("youtube", "v3", http=http, developerKey="x"))
    try:
        ch.insert_video(video, body)
        raise AssertionError("expected QuotaError")
    except youtube.QuotaError:
        pass

    http = HttpMockSequence([({"status": "200"}, json.dumps({"items": [{
        "id": "UCgood", "snippet": {"title": "IRG"},
        "contentDetails": {"relatedPlaylists": {"uploads": "UUgood"}}}]}).encode())])
    ch = youtube.Channel(build("youtube", "v3", http=http, developerKey="x"))
    assert ch.whoami() == {"id": "UCgood", "title": "IRG", "uploads": "UUgood"}


def test_describe_state(tmp):
    assert youtube.describe_state(None).startswith("not found")
    line = youtube.describe_state({"status": {"privacyStatus": "private", "uploadStatus": "rejected",
                                              "rejectionReason": "copyright"},
                                   "contentDetails": {"regionRestriction": {"blocked": ["US", "CA"]}}})
    assert "REJECTED: copyright" in line and "BLOCKED in CA, US" in line


if __name__ == "__main__":
    failed = 0
    for name, fn in sorted(globals().items()):
        if name.startswith("test_") and callable(fn):
            with tempfile.TemporaryDirectory() as d:
                try:
                    fn(Path(d))
                    print(f"ok    {name}")
                except Exception as e:  # noqa: BLE001
                    failed += 1
                    print(f"FAIL  {name}: {type(e).__name__}: {e}")
    sys.exit(1 if failed else 0)
