"""Checks for the emails. Nothing is sent: the mail server is a stand-in.

    cd uncon-pipeline/worker
    uv run --with-requirements requirements.txt python ../tests/test_notify.py
"""

from __future__ import annotations

import os
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "worker"))
tmp = Path(tempfile.mkdtemp())
(tmp / "smtp").write_text("SMTP server: mail.example\nPort: 465\nUsername: granny@example.org\nPassword: pw: with colon\n")
os.environ.update({"UNCON_EMAIL": "1", "UNCON_SMTP_FILE": str(tmp / "smtp"), "UNCON_NOTIFY_TO": "boss@example.org"})

import notify  # noqa: E402
from card import render_card  # noqa: E402

SENT = []


class FakeSMTP:
    def __init__(self, host, port, **kw):
        self.host, self.port = host, port

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def login(self, user, password):
        self.auth = (user, password)

    def send_message(self, msg):
        SENT.append((self, msg))


notify.smtplib.SMTP_SSL = FakeSMTP
META = {"kind": "show_and_tell", "gaggle": "Santa Fe", "title": "no more pipelines", "tune": "Clementine",
        "songwriters": "Jo Wood", "submitter_name": "Mary O'Brien", "submitter_email": "mary@example.com",
        "notes": "Second take.\nUse this one <please>", "lyrics": "a\nb\nc"}


def body(msg, kind):
    return msg.get_body((kind,)).get_content()


def check(name, ok, detail=""):
    print(("ok    " if ok else "FAIL  ") + name + (f": {detail}" if detail and not ok else ""))
    return ok


results = []
results.append(check("submitter mail sent", notify.submitter_received(META)))
smtp, m = SENT[-1]
results.append(check("goes to the submitter from the granny address",
                     m["To"] == "mary@example.com" and "granny@example.org" in m["From"] and smtp.auth == ("granny@example.org", "pw: with colon")))
results.append(check("subject has the fixed-case title", m["Subject"] == "We got your video: No More Pipelines", m["Subject"]))
t = body(m, "plain")
results.append(check("greets by name, names the gaggle, signs off", "Hello Mary O'Brien," in t and "Santa Fe Raging Grannies" in t and "Rage on,\nSteph" in t))
results.append(check("no em dashes in what a granny reads", "—" not in t and "—" not in body(m, "html")))
results.append(check("submitter mail does not carry their note or the report address", "Second take" not in t and "boss@" not in str(m)))

card = tmp / "card.png"
render_card("show_and_tell", "Santa Fe", "no more pipelines", "Clementine").save(card)
results.append(check("report sent", notify.report("uploaded", "u27-x", META, {"YouTube": "https://youtu.be/abc", "Status sheet": "https://sheet"}, card=card, extra={"Length": "2:41"})))
smtp, m = SENT[-1]
t, h = body(m, "plain"), body(m, "html")
results.append(check("report goes to the Web Granny", m["To"] == "boss@example.org"))
results.append(check("report lists the form, the links and the length",
                     all(x in t for x in ("Santa Fe", "Clementine", "Jo Wood", "mary@example.com", "Second take.", "https://youtu.be/abc", "https://sheet", "2:41", "3 lines"))))
results.append(check("html escapes what was typed", "&lt;please&gt;" in h and "<please>" not in h))
images = [p for p in m.walk() if p.get_content_type() == "image/png"]
results.append(check("title card is embedded", len(images) == 1 and "cid:card" in h and images[0]["Content-ID"] == "<card>"))

results.append(check("flagged report says why", notify.report("flagged", "u27-x", META, problem="too_long") and "too_long" in body(SENT[-1][1], "plain") and "FLAGGED" in SENT[-1][1]["Subject"]))
n = len(SENT)
results.append(check("bad address is refused, quietly", notify.submitter_received({**META, "submitter_email": "not an address"}) is False and len(SENT) == n))
results.append(check("header injection is flattened", notify.send("a@example.org", "hi\nBcc: evil@example.org", "x") and "evil" not in (SENT[-1][1]["Bcc"] or "") and "\n" not in SENT[-1][1]["Subject"]))


class Broken(FakeSMTP):
    def login(self, *a):
        raise OSError("server down")


notify.smtplib.SMTP_SSL = Broken
results.append(check("a mail failure returns False and does not raise", notify.report("failed", "u27-x", META, problem="boom") is False))
notify.smtplib.SMTP_SSL = FakeSMTP
notify.ENABLED = False
n = len(SENT)
results.append(check("nothing is sent when emails are off", notify.submitter_received(META) is False and len(SENT) == n))
sys.exit(0 if all(results) else 1)
