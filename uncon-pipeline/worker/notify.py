"""Emails from the UnCon worker (step 8, the email half).

Two kinds:
  - to the person who sent a video: "we got it", once, when the file arrives
  - to the Web Granny: one report per submission when it reaches the end of
    the line (uploaded to YouTube, or archived when YouTube is off), and a
    warning when one is flagged or fails

Off unless UNCON_EMAIL=1. Nothing here ever raises: a mail problem is logged
and the video carries on.

Settings (environment):
    UNCON_EMAIL        1 = send emails
    UNCON_SMTP_FILE    text file with "SMTP server:", "Username:" and
                       "Password:" lines (default ~/.irg-webgranny-smtp)
    UNCON_NOTIFY_TO    where the Web Granny's reports go
                       (default webgranny@gmail.com)

    python3 notify.py --test you@example.org    send one sample of each
"""

from __future__ import annotations

import html
import os
import re
import smtplib
import ssl
import sys
from datetime import datetime, timezone
from email.message import EmailMessage
from email.utils import formataddr, make_msgid
from pathlib import Path

from card import KIND_LABEL, fix_case, gaggle_display_name

ENABLED = os.environ.get("UNCON_EMAIL") == "1"
SMTP_FILE = Path(os.environ.get("UNCON_SMTP_FILE", "~/.irg-webgranny-smtp")).expanduser()
NOTIFY_TO = os.environ.get("UNCON_NOTIFY_TO", "webgranny@gmail.com").strip()
FROM_NAME = "IRG Web Granny"
EMAIL = re.compile(r"^[^@\s<>,;]+@[^@\s<>,;]+\.[^@\s<>,;]+$")


def _log(msg: str) -> None:
    print(f"{datetime.now(timezone.utc):%Y-%m-%d %H:%M:%S} mail: {msg}", flush=True)


def _settings() -> dict:
    found = {}
    for line in SMTP_FILE.read_text(encoding="utf-8-sig").splitlines():
        key, _, value = line.partition(":")
        key = key.strip().lower()
        if key in ("smtp server", "username", "password") and key not in found:
            found[key] = value.strip()
    if len(found) < 3:
        raise RuntimeError("the SMTP file needs SMTP server, Username and Password lines")
    return found


def _one_line(text: str) -> str:
    """Safe for a header: no line breaks."""
    return " ".join(str(text or "").split())


def send(to: str, subject: str, text: str, body_html: str = "",
         inline: Path | None = None, force: bool = False) -> bool:
    """Send one email from the Web Granny's address. `inline` is a picture
    shown in the HTML (referenced there as cid:card) and attached. Returns
    True if the server took it. Never raises."""
    if not (ENABLED or force):
        return False
    to = _one_line(to)
    if not EMAIL.match(to):
        _log(f"not sent, {to!r} is not an email address")
        return False
    try:
        s = _settings()
        msg = EmailMessage()
        msg["From"] = formataddr((FROM_NAME, s["username"]))
        msg["To"] = to
        msg["Subject"] = _one_line(subject)[:200]
        msg["Message-ID"] = make_msgid(domain=s["username"].split("@")[-1])
        msg.set_content(text)
        if body_html:
            msg.add_alternative(body_html, subtype="html")
            if inline and inline.is_file():
                msg.get_payload()[1].add_related(
                    inline.read_bytes(), "image", "png", cid="<card>", filename="title-card.png")
        with smtplib.SMTP_SSL(s["smtp server"], 465, timeout=30,
                              context=ssl.create_default_context()) as smtp:
            smtp.login(s["username"], s["password"])
            smtp.send_message(msg)
        _log(f"sent “{msg['Subject']}” to {to}")
        return True
    except Exception as e:  # noqa: BLE001 - mail must never stop a video
        _log(f"FAILED to send to {to}: {type(e).__name__}: {str(e)[:200]}")
        return False


def _wrap(inner: str) -> str:
    return ('<div style="font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.5;'
            f'color:#2C2A22;max-width:640px">{inner}</div>')


def submitter_received(meta: dict, force: bool = False) -> bool:
    """The "we got it" note to whoever filled in the form."""
    try:
        name = _one_line(meta.get("submitter_name", ""))
        title = fix_case(_one_line(meta.get("title", ""))) or "your video"
        who = _one_line(meta.get("gaggle_display") or gaggle_display_name(meta.get("gaggle", "")))
        kind = KIND_LABEL.get(meta.get("kind", ""), "")
        rows = [("Gaggle", who), ("Title", title), ("For", f"UnCon 2027 {kind}".strip())]
        hello = f"Hello {name}," if name else "Hello,"
        p1 = "Your video arrived safe and sound. Here is what we have:"
        p2 = ("What happens next: we tidy it up, put a title card on the front, and get it "
              "ready for the UnCon in June 2027. You don't need to do anything else. If "
              "something is wrong with the file, the Web Granny will write to you.")
        p3 = "Want to change something, or sent the wrong take? Just reply to this email."
        text = "\n\n".join([
            hello, p1, "\n".join(f"  {k}: {v}" for k, v in rows if v), p2, p3,
            "Rage on,\nSteph\nIRG Web Granny"])
        e = html.escape
        body = _wrap(
            f"<p>{e(hello)}</p><p>{e(p1)}</p><p>"
            + "<br>".join(f"<strong>{e(k)}:</strong> {e(v)}" for k, v in rows if v)
            + f"</p><p>{e(p2)}</p><p>{e(p3)}</p><p>Rage on,<br>Steph<br>IRG Web Granny</p>")
        return send(meta.get("submitter_email", ""), f"We got your video: {title}", text, body,
                    force=force)
    except Exception as e:  # noqa: BLE001
        _log(f"FAILED to build the submitter email: {e}")
        return False


EVENTS = {
    "uploaded": "On YouTube (private)",
    "archived": "Archived",
    "flagged": "FLAGGED, needs you",
    "failed": "FAILED",
    "youtube_failed": "Archived, but the YouTube upload FAILED",
}


def report(event: str, submission_id: str, meta: dict, links: dict | None = None,
           problem: str = "", card: Path | None = None, extra: dict | None = None,
           force: bool = False) -> bool:
    """The Web Granny's report on one submission.

    meta: the form fields (ready.json), or a status-sheet row; whatever is
    there is listed. links: {label: url}. problem: flags or error text.
    """
    try:
        g = lambda k: str(meta.get(k) or "").strip()  # noqa: E731
        who = _one_line(g("gaggle_display") or g("gaggle"))
        title = _one_line(g("title"))
        kind = KIND_LABEL.get(g("kind"), g("kind"))
        fields = [
            ("Kind", kind), ("Gaggle", who), ("Title", title), ("Tune", g("tune")),
            ("Songwriters", g("songwriters")),
            ("Sent by", " ".join(p for p in (g("submitter_name"),
                                              f"<{g('submitter_email')}>" if g("submitter_email") else "") if p)),
            ("Their note", g("notes")), ("Description", g("description")),
            ("Lyrics", f"{len(g('lyrics').splitlines())} lines" if g("lyrics") else ""),
        ]
        fields += [(k, str(v)) for k, v in (extra or {}).items() if v]
        fields.append(("Submission", submission_id))
        fields = [(k, v) for k, v in fields if v]
        links = {k: v for k, v in (links or {}).items() if v}
        headline = EVENTS.get(event, event)
        subject = f"[UnCon video] {headline}: {who or 'unknown gaggle'}: {title or 'untitled'}"

        text = [headline + "."]
        if problem:
            text.append(f"What happened: {problem}")
        text.append("\n".join(f"{k}: {v}" for k, v in fields))
        if links:
            text.append("\n".join(f"{k}: {v}" for k, v in links.items()))
        if event == "flagged":
            text.append("The file is waiting in the bucket. Process it anyway with --force, "
                        "or remove it with --discard.")

        e = html.escape
        parts = [f'<p style="font-size:18px"><strong>{e(headline)}</strong></p>']
        if problem:
            parts.append(f'<p style="background:#fde4e4;padding:10px 12px;border-radius:6px">'
                         f"<strong>What happened:</strong> {e(problem)}</p>")
        parts.append('<table style="border-collapse:collapse">' + "".join(
            f'<tr><td style="padding:3px 14px 3px 0;color:#5C584A;vertical-align:top">{e(k)}</td>'
            f'<td style="padding:3px 0">{e(v).replace(chr(10), "<br>")}</td></tr>'
            for k, v in fields) + "</table>")
        if links:
            parts.append("<p>" + "<br>".join(
                f'{e(k)}: <a href="{e(v, quote=True)}">{e(v)}</a>' for k, v in links.items()) + "</p>")
        has_card = bool(card and Path(card).is_file())
        if has_card:
            parts.append('<p><img src="cid:card" alt="Title card" width="560" '
                         'style="max-width:100%;height:auto;border:1px solid #ddd"></p>')
        return send(NOTIFY_TO, subject, "\n\n".join(text), _wrap("".join(parts)),
                    inline=Path(card) if has_card else None, force=force)
    except Exception as e:  # noqa: BLE001
        _log(f"FAILED to build the report email: {e}")
        return False


def main() -> int:
    if len(sys.argv) != 3 or sys.argv[1] != "--test":
        print(__doc__)
        return 1
    import tempfile

    from card import render_card

    to = sys.argv[2]
    meta = {"kind": "show_and_tell", "gaggle": "Portland", "gaggle_display": "Portland Raging Grannies",
            "title": "sample song (this is a test)", "tune": "Clementine", "songwriters": "Jo Wood",
            "submitter_name": "Test Granny", "submitter_email": to,
            "notes": "This is a test email from the UnCon worker.",
            "description": "Sung at the capitol.", "lyrics": "Line one\nLine two"}
    card = Path(tempfile.mkdtemp()) / "card.png"
    render_card(meta["kind"], meta["gaggle"], meta["title"], meta["tune"]).save(card)
    global NOTIFY_TO
    NOTIFY_TO = to
    ok1 = submitter_received(meta, force=True)
    ok2 = report("uploaded", "u27-00000000-testtest00", meta,
                 {"YouTube": "https://youtu.be/example", "Status sheet": "https://docs.google.com/spreadsheets/d/example",
                  "Drive folder": "https://drive.google.com/drive/folders/example"},
                 card=card, extra={"Length": "2:41", "Source video": "1920x1080 landscape"}, force=True)
    ok3 = report("flagged", "u27-00000000-testtest00", meta, {"Status sheet": "https://docs.google.com/spreadsheets/d/example"},
                 problem="too_long: 6:10, the limit for Show and Tell is 5:00", force=True)
    print("submitter:", ok1, "| report:", ok2, "| flagged:", ok3)
    return 0 if ok1 and ok2 and ok3 else 1


if __name__ == "__main__":
    sys.exit(main())
