"""End-to-end test of the upload endpoints against a local `wrangler pages dev`.

Start the server first (see uncon-pipeline/README.md), then:
    python3 test_intake.py http://localhost:8788 /path/to/video.mp4
"""

import hashlib
import json
import sys
import urllib.error
import urllib.parse
import urllib.request

BASE, VIDEO = sys.argv[1].rstrip("/"), sys.argv[2]
PASSWORD = "testpw"


def call(method, path, body=None, headers=None, raw=False):
    data = body if raw or body is None else json.dumps(body).encode()
    h = {"Origin": BASE, **(headers or {})}
    if not raw and body is not None:
        h["Content-Type"] = "application/json"
    req = urllib.request.Request(BASE + path, data=data, method=method, headers=h)
    try:
        with urllib.request.urlopen(req, timeout=120) as res:
            return res.status, json.loads(res.read())
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read() or b"{}")


def form(**over):
    base = {
        "password": PASSWORD, "cf-turnstile-response": "XXXX.DUMMY.TOKEN.XXXX", "hp": "",
        "name": "Test Granny", "email": "test@example.com", "gaggle": "Santa Fe",
        "gaggle_display": "Santa Fe Raging Grannies", "gaggle_listed": True,
        "kind": "show_and_tell", "title": "Don't Frack Our Mother", "tune": "A Tune",
        "songwriters": "A Granny", "description": "Sung at the capitol.", "lyrics": "la\nla",
        "notes": "", "permission": True, "link": "", "file": None,
    }
    base.update(over)
    return base


def check(label, ok, detail=""):
    print(("PASS " if ok else "FAIL ") + label + (f"  [{detail}]" if detail and not ok else ""))
    if not ok:
        check.failed = True


check.failed = False
blob = open(VIDEO, "rb").read()
fileinfo = {"name": "My Video.MOV", "size": len(blob), "type": "video/quicktime"}

# --- refusals ---
s, d = call("POST", "/api/uncon/start", form(password="wrong", file=fileinfo))
check("wrong password refused", s == 401, f"{s} {d}")
s, d = call("POST", "/api/uncon/start", form(file=fileinfo), headers={"Origin": "https://evil.example"})
check("other-site origin refused", s == 403, f"{s} {d}")
s, d = call("POST", "/api/uncon/start", form(permission=False, file=fileinfo))
check("missing permission refused", s == 400, f"{s} {d}")
s, d = call("POST", "/api/uncon/start", form(file={"name": "notes.exe", "size": 10, "type": ""}))
check("non-video extension refused", s == 400, f"{s} {d}")
s, d = call("POST", "/api/uncon/start", form())
check("no file and no link refused", s == 400, f"{s} {d}")
s, d = call("POST", "/api/uncon/start", form(hp="i am a bot", file=fileinfo))
check("honeypot gets a fake ok and no upload", s == 200 and "uploadId" not in d, f"{s} {d}")

# --- link submission ---
s, d = call("POST", "/api/uncon/start", form(link="https://drive.google.com/file/d/abc/view"))
check("link submission accepted", s == 200 and d.get("mode") == "link", f"{s} {d}")
s, d = call("POST", "/api/uncon/start", form(link="http://insecure.example/video.mp4"))
check("non-https link refused", s == 400, f"{s} {d}")

# --- file submission ---
s, start = call("POST", "/api/uncon/start", form(file=fileinfo))
check("start accepted", s == 200 and start.get("mode") == "file", f"{s} {start}")
qs = urllib.parse.urlencode({"id": start["id"], "uploadId": start["uploadId"], "token": start["token"]})
size, n_parts = start["partSize"], start["parts"]
print(f"     id {start['id']}, {len(blob)} bytes in {n_parts} parts")

bad = urllib.parse.urlencode({"id": start["id"], "uploadId": start["uploadId"], "token": "9999999999.deadbeef"})
s, d = call("PUT", f"/api/uncon/part?{bad}&n=1", blob[:size], raw=True)
check("forged token refused", s == 401, f"{s} {d}")
s, d = call("PUT", f"/api/uncon/part?{qs}&n=1", blob[:1000], raw=True)
check("wrong-size chunk refused", s == 400, f"{s} {d}")
s, d = call("PUT", f"/api/uncon/part?{qs}&n={n_parts + 1}", blob[:size], raw=True)
check("out-of-range part refused", s == 400, f"{s} {d}")

parts = []
for n in range(n_parts, 0, -1):  # out of order on purpose
    s, d = call("PUT", f"/api/uncon/part?{qs}&n={n}", blob[(n - 1) * size : n * size], raw=True)
    if s != 200:
        check(f"part {n}", False, f"{s} {d}")
    parts.append({"partNumber": d.get("partNumber"), "etag": d.get("etag")})
s, d = call("PUT", f"/api/uncon/part?{qs}&n=1", blob[:size], raw=True)  # retry of a part
parts = [p for p in parts if p["partNumber"] != 1] + [{"partNumber": 1, "etag": d.get("etag")}]
check("all parts uploaded, part 1 re-sent", s == 200 and len(parts) == n_parts)

s, d = call("PUT", f"/api/uncon/cover?{qs}", b"\xff\xd8\xff" + b"0" * 2000, raw=True,
            headers={"Content-Type": "image/jpeg"})
check("cover picture accepted", s == 200, f"{s} {d}")
s, d = call("PUT", f"/api/uncon/cover?{qs}", b"hello", raw=True, headers={"Content-Type": "text/html"})
check("non-image cover refused", s == 400, f"{s} {d}")

body = {"id": start["id"], "uploadId": start["uploadId"], "token": start["token"]}
s, d = call("POST", "/api/uncon/complete", {**body, "parts": parts[:-1]})
check("complete with a part missing refused", s == 400, f"{s} {d}")
s, d = call("POST", "/api/uncon/complete", {**body, "parts": parts})
check("complete accepted", s == 200 and d.get("ok"), f"{s} {d}")
s, d = call("POST", "/api/uncon/complete", {**body, "parts": parts})
check("complete twice is harmless", s == 200 and d.get("ok"), f"{s} {d}")

print(json.dumps({"id": start["id"], "sha256": hashlib.sha256(blob).hexdigest(), "size": len(blob)}))
sys.exit(1 if check.failed else 0)
