"""Tests of the UnCon Planning Hub API against a local `wrangler pages dev`.

Start the server first (see uncon-pipeline/README.md) with an EMPTY database, then:
    python3 test_hub.py http://localhost:8788
"""

import json
import sys
import urllib.error
import urllib.request

BASE = sys.argv[1].rstrip("/")
PASSWORD = "committeepw"
KEY = "local-test-key-0123456789abcdefghij"
TOKEN = ""


def call(method, path, body=None, token=None, origin=None):
    h = {"Origin": origin or BASE}
    if body is not None:
        h["Content-Type"] = "application/json"
    t = TOKEN if token is None else token
    if t:
        h["Authorization"] = "Bearer " + t
    req = urllib.request.Request(BASE + path, method=method, headers=h,
                                 data=None if body is None else json.dumps(body).encode())
    try:
        with urllib.request.urlopen(req, timeout=60) as res:
            return res.status, json.loads(res.read())
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read() or b"{}")


def check(label, ok, detail=""):
    print(("PASS " if ok else "FAIL ") + label + (f"  [{detail}]" if detail and not ok else ""))
    if not ok:
        check.failed = True


check.failed = False


def item(action, table, actor=None, **kw):
    body = {"table": table, "action": action, "actor": actor}
    for k in ("id", "base"):
        if k in kw:
            body[k] = kw.pop(k)
    body["values"] = kw.pop("values", kw)
    return call("POST", "/api/uncon/hub/items", body)


def state():
    return call("GET", "/api/uncon/hub/state")[1]


def tasks_for(person_id):
    return [t for t in state()["tasks"] if t["owner_id"] == person_id]


# --- sign-in ---
s, d = call("GET", "/api/uncon/hub/state", token="")
check("no token refused", s == 401, f"{s} {d}")
s, d = call("GET", "/api/uncon/hub/state", token="9999999999.deadbeef")
check("forged token refused", s == 401, f"{s} {d}")
s, d = call("POST", "/api/uncon/hub/login", {"password": "wrong", "cf-turnstile-response": "XXXX.DUMMY.TOKEN.XXXX"}, token="")
check("wrong password refused", s == 401, f"{s} {d}")
s, d = call("POST", "/api/uncon/hub/login", {"password": "testpw", "cf-turnstile-response": "XXXX.DUMMY.TOKEN.XXXX"}, token="")
check("gaggle password is not the committee password", s == 401, f"{s} {d}")
s, d = call("POST", "/api/uncon/hub/login", {"password": PASSWORD, "cf-turnstile-response": "XXXX.DUMMY.TOKEN.XXXX"},
            token="", origin="https://evil.example")
check("other-site origin refused", s == 403, f"{s} {d}")
s, d = call("POST", "/api/uncon/hub/login", {"password": PASSWORD, "cf-turnstile-response": "XXXX.DUMMY.TOKEN.XXXX"}, token="")
check("right password accepted", s == 200 and d.get("token"), f"{s} {d}")
TOKEN = d.get("token", "")

st = state()
check("seven sub-committees seeded", len(st["committees"]) == 7, str(len(st.get("committees", []))))
check("no people yet", st["people"] == [])
workshops = st["committees"][0]

# --- people and handles ---
s, d = item("create", "tasks", title="No name yet")
check("change without a name refused", s == 403, f"{s} {d}")
s, d = item("create", "people", name="Nora", handle="Nora")
check("a new member can add herself", s == 200, f"{s} {d}")
nora = d["item"]["id"]
s, d = item("create", "people", nora, name="Jo W", handle="JoW")
jo = d["item"]["id"]
s, d = item("create", "people", nora, name="Jo-Hanna", handle="Jo-Hanna")
johanna = d["item"]["id"]
s, d = item("create", "people", nora, name="Other Nora", handle="nora")
check("clashing tag name refused (capitals ignored)", s == 400, f"{s} {d}")
s, d = item("create", "people", nora, name="Spacey", handle="two words")
check("tag name with a space refused", s == 400, f"{s} {d}")

# --- create, edit, stale edit, archive, restore ---
s, d = item("create", "tasks", nora, title="Draft the guidelines", committee_id=workshops["id"],
            owner_id=nora, due="2027-01-05", evil="x", src_table="meetings", done_at=5)
t = d.get("item", {})
check("to-do created", s == 200 and t.get("title") == "Draft the guidelines" and t.get("due") == "2027-01-05", f"{s} {d}")
check("fields outside the whitelist ignored", "evil" not in t and t.get("src_table") is None and t.get("done_at") is None)
s, d = item("create", "tasks", nora, title="")
check("empty title refused", s == 400, f"{s} {d}")
s, d = item("create", "tasks", nora, title="x", due="next week")
check("bad date refused", s == 400, f"{s} {d}")
s, d = item("create", "tasks", nora, title="x", owner_id=99999)
check("unknown owner refused", s == 400, f"{s} {d}")

s, d = item("update", "tasks", jo, id=t["id"], base=t["updated_at"], values={"done": True})
t2 = d.get("item", {})
check("to-do ticked off", s == 200 and t2.get("done") == 1 and t2.get("done_at") and t2.get("updated_by") == "Jo W", f"{s} {d}")
s, d = item("update", "tasks", nora, id=t["id"], base=t["updated_at"], values={"title": "Stale"})
check("stale edit refused, with the current item", s == 409 and d.get("conflict") and d["item"]["done"] == 1, f"{s} {d}")
check("stale edit changed nothing", [x for x in state()["tasks"] if x["id"] == t["id"]][0]["title"] == "Draft the guidelines")

s, d = item("archive", "tasks", nora, id=t["id"], base=t2["updated_at"])
t3 = d.get("item", {})
check("archive hides the item", s == 200 and all(x["id"] != t["id"] for x in state()["tasks"]), f"{s} {d}")
s, d = item("restore", "tasks", nora, id=t["id"], base=t3["updated_at"])
check("restore (undo) brings it back", s == 200 and any(x["id"] == t["id"] for x in state()["tasks"]), f"{s} {d}")

s, d = item("update", "committees", nora, id=workshops["id"], base=workshops["updated_at"],
            values={"members": [nora, jo, "junk", jo]})
check("members saved as a clean list", s == 200 and d["item"]["members"] == [nora, jo], f"{s} {d}")
workshops = d["item"]

s, d = item("create", "documents", nora, title="2018 budget", year=2018, url="javascript:alert(1)")
check("non-web link refused", s == 400, f"{s} {d}")
s, d = item("create", "documents", nora, title="2018 budget", year=2018, url="https://example.org/doc")
check("document created", s == 200, f"{s} {d}")
doc = d["item"]
s, d = item("create", "lessons", nora, text="Leave gaps between sessions.", topic="Schedule",
            applies="zoom", document_id=doc["id"])
check("lesson created", s == 200 and d["item"]["applies"] == "zoom", f"{s} {d}")
s, d = item("create", "lessons", nora, text="x", applies="mars")
check("bad choice refused", s == 400, f"{s} {d}")
s, d = item("create", "secrets", nora, text="x")
check("unknown table refused", s == 400, f"{s} {d}")

# --- @name tagging ---
notes = "\n".join([
    "Present: everyone. Nora chaired.",                       # a name without @ is not a to-do
    "- @Nora send the video guidelines to Steph",              # one line, one to-do
    "@jow @Jo-Hanna, gather memorial photos",                 # two names, two to-dos; capitals ignored
    "Write to nora@example.org about it",                      # an email address is not a tag
    "@Nor book the room",                                      # nobody by that name
    "@Nora",                                                   # a tag with no words makes nothing
])
s, d = item("create", "meetings", nora, date="2026-12-29", title="Planning", notes=notes, zoom="https://example.org/j/1?pwd=abc")
check("meeting keeps its Zoom link", s == 200 and d["item"]["zoom"].endswith("?pwd=abc"), f"{s} {d}")
m = d.get("item", {})
made = d.get("made", [])
check("tagged lines made three to-dos", s == 200 and len(made) == 3, f"{s} {[x['title'] for x in made]}")
check("the to-do is the line without the tag",
      [x["title"] for x in made if x["owner_id"] == nora] == ["Send the video guidelines to Steph"], str(made))
check("two names on a line make one to-do each",
      sorted(x["owner_id"] for x in made if x["title"] == "Gather memorial photos") == sorted([jo, johanna]), str(made))
check("to-dos point back at the note", all(x["src_table"] == "meetings" and x["src_id"] == m["id"] for x in made))
check("unknown name reported, no to-do", d.get("unknown") == ["Nor"], str(d.get("unknown")))

s, d = item("update", "meetings", nora, id=m["id"], base=m["updated_at"], values={"notes": notes})
m = d["item"]
check("saving again makes no duplicates", d["made"] == [] and len(tasks_for(nora)) == 2, f"{d['made']} {len(tasks_for(nora))}")

reworded = notes.replace("send the video guidelines to Steph", "send the video guidelines to Steph by Friday")
s, d = item("update", "meetings", nora, id=m["id"], base=m["updated_at"], values={"notes": reworded})
m = d["item"]
titles = [x["title"] for x in tasks_for(nora)]
check("rewording the line rewords an untouched to-do",
      d["made"] == [] and "Send the video guidelines to Steph by Friday" in titles and len(titles) == 2, str(titles))

# Someone edits the to-do by hand; a later rewording of the line must leave it alone.
mine = [x for x in tasks_for(nora) if x["title"].startswith("Send the video")][0]
s, d = item("update", "tasks", nora, id=mine["id"], base=mine["updated_at"], values={"title": "Guidelines to Steph (Nora's wording)"})
again = reworded.replace("by Friday", "by Monday")
s, d = item("update", "meetings", nora, id=m["id"], base=m["updated_at"], values={"notes": again})
m = d["item"]
titles = [x["title"] for x in tasks_for(nora)]
check("a hand-edited to-do is not reworded, and none is added",
      d["made"] == [] and "Guidelines to Steph (Nora's wording)" in titles and len(titles) == 2, str(titles))

s, d = item("update", "meetings", nora, id=m["id"], base=m["updated_at"], values={"notes": "All done."})
m = d["item"]
check("deleting the lines leaves the to-dos in place", len(tasks_for(nora)) == 2 and len(tasks_for(jo)) == 1)
check("the links are forgotten", [x for x in state()["mentions"] if x["src_id"] == m["id"]] == [])

s, d = item("update", "committees", nora, id=workshops["id"], base=workshops["updated_at"],
            values={"notes": "@Jo-Hanna find three workshop leaders"})
check("a to-do tagged in sub-committee notes is filed under it",
      len(d["made"]) == 1 and d["made"][0]["committee_id"] == workshops["id"], str(d.get("made")))

s, d = item("update", "tasks", nora, id=t["id"], base=[x for x in state()["tasks"] if x["id"] == t["id"]][0]["updated_at"],
            values={"notes": "@JoW please check"})
check("a tag inside a to-do's own notes makes nothing", d["made"] == [], str(d.get("made")))

# --- the tools key (imports from notes, the worker, the backup) ---
def keyed(body, key=KEY):
    req = urllib.request.Request(BASE + "/api/uncon/hub/items", method="POST", data=json.dumps(body).encode(),
                                 headers={"Origin": BASE, "Content-Type": "application/json", "Authorization": "Key " + key})
    try:
        with urllib.request.urlopen(req, timeout=60) as res:
            return res.status, json.loads(res.read())
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read() or b"{}")


imp = {"table": "decisions", "action": "create", "actor": nora, "via": "from the Dec 15 meeting notes",
       "ref": "CA-2026-12-15-A-02", "values": {"text": "Video submissions close May 1, 2027.", "date": "2026-12-15"}}
s, d = keyed(imp, key="x" * 40)
check("wrong key refused", s == 401, f"{s} {d}")
s, d = keyed(imp)
check("key lets an import in, labelled with its source",
      s == 200 and d["item"]["updated_by"] == "Nora (from the Dec 15 meeting notes)", f"{s} {d}")
s, d = keyed(imp)
check("the same reference is applied only once",
      s == 200 and d.get("skipped") and len([x for x in state()["decisions"] if x["text"].startswith("Video submissions")]) == 1, f"{s} {d}")
s, d = item("create", "decisions", nora, text="Browser cannot label", via="sneaky", ref="CA-2026-12-15-A-02")
check("a browser session cannot use via or ref", s == 200 and d["item"]["updated_by"] == "Nora" and not d.get("skipped"), f"{s} {d}")

# --- schedule ---
s, d = item("create", "sessions", nora, title="Opening circle", day="2027-06-18", start="16:00", minutes=60,
            kind="social", status="planned", room="Main room", notes="@JoW lead the opening song")
check("session created, and its notes can tag a to-do",
      s == 200 and d["item"]["start"] == "16:00" and len(d["made"]) == 1, f"{s} {d}")
s, d = item("create", "sessions", nora, title="Bad time", day="2027-06-18", start="4pm")
check("bad time refused", s == 400, f"{s} {d}")
s, d = item("create", "sessions", nora, title="No day")
check("session without a day refused", s == 400, f"{s} {d}")
s, d = item("create", "sessions", nora, title="Bad kind", day="2027-06-18", kind="party")
check("bad session kind refused", s == 400, f"{s} {d}")

# --- open questions and the parking lot ---
s, d = item("create", "questions", nora, text="Do we hold a business meeting?", kind="open")
q = d.get("item", {})
check("open question created", s == 200 and q.get("status") == "open", f"{s} {d}")
s, d = item("update", "questions", nora, id=q["id"], base=q["updated_at"], values={"status": "settled", "answer": "Yes, on the last day."})
check("question settled with its answer", s == 200 and d["item"]["answer"].startswith("Yes"), f"{s} {d}")
s, d = item("create", "questions", nora, text="Movie nights", kind="garage")
check("bad question kind refused", s == 400, f"{s} {d}")

# --- volunteers and links ---
s, d = item("create", "volunteers", nora, name="Willing Granny", email="willing@example.org", gaggle="Calgary", offered="Spreadsheets")
check("volunteer created, answered by default", s == 200 and d["item"]["status"] == "answered", f"{s} {d}")
s, d = item("create", "volunteers", nora, name="X", status="maybe")
check("bad volunteer status refused", s == 400, f"{s} {d}")
s, d = item("create", "links", nora, title="Zoom", url="https://example.org/j/1?pwd=abc", about="Same every time")
check("link created with its address intact", s == 200 and d["item"]["url"].endswith("?pwd=abc"), f"{s} {d}")
s, d = item("create", "links", nora, title="Bad", url="javascript:alert(1)")
check("non-web link on the links page refused", s == 400, f"{s} {d}")

# --- trackers ---
s, d = item("create", "nominations", nora, nominee="A Fine Woman", gaggle="Ottawa", status="bio_requested",
            notes="@JoW ask Ottawa for the bio")
check("nomination created, and its notes can tag a to-do", s == 200 and len(d["made"]) == 1 and d["made"][0]["owner_id"] == jo, f"{s} {d}")
s, d = item("create", "memorial", nora, name="A Dear Granny", gaggle="Montreal", has_photo=True, status="asked")
check("memorial entry created", s == 200 and d["item"]["has_photo"] == 1, f"{s} {d}")
s, d = item("create", "gaggles", nora, name="Santa Fe", status="coming")
check("gaggle status created", s == 200 and d["item"]["status"] == "coming", f"{s} {d}")
s, d = item("create", "gaggles", nora, name="Nowhere", status="maybe")
check("bad gaggle status refused", s == 400, f"{s} {d}")
s, d = item("create", "videos", nora, sid="u27-20261214-aaaaaaaaaa", title="x")
check("members cannot write the video list", s == 400, f"{s} {d}")


def feed(videos, key=KEY, auth="Key "):
    req = urllib.request.Request(BASE + "/api/uncon/hub/videos", method="POST", data=json.dumps({"videos": videos}).encode(),
                                 headers={"Origin": BASE, "Content-Type": "application/json", "Authorization": auth + key})
    try:
        with urllib.request.urlopen(req, timeout=60) as res:
            return res.status, json.loads(res.read())
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read() or b"{}")


vid = {"sid": "u27-20261214-dkwva4nl7s", "kind": "show_and_tell", "gaggle": "Portland", "title": "Frog Song",
       "status": "archived", "duration": "2:30", "flags": "", "received": "2026-12-14 20:01",
       "submitter_email": "private@example.org", "submitter_name": "Private Person"}
s, d = feed([vid], key=TOKEN, auth="Bearer ")
check("a browser session cannot feed videos", s == 403, f"{s} {d}")
s, d = feed([vid, {"sid": "not-an-id", "title": "junk"}])
check("worker feeds a video; a bad id is ignored", s == 200 and d["changed"] == 1, f"{s} {d}")
s, d = feed([vid])
check("the same report again changes nothing", s == 200 and d["changed"] == 0, f"{s} {d}")
s, d = feed([{**vid, "status": "uploaded"}])
v = state()["videos"]
check("a status change updates the one row", d["changed"] == 1 and len(v) == 1 and v[0]["status"] == "uploaded", f"{d} {v}")
check("no submitter details stored", "private" not in json.dumps(v).lower())

# --- log and export ---
st = state()
check("changes are logged with who made them",
      any(x["actor"] == "Jo W" and x["action"] == "finished" for x in st["log"]), str(st["log"][:3]))
s, ex = call("GET", "/api/uncon/hub/export")
check("export has everything in state", s == 200 and all(len(ex[k]) >= len(st[k]) for k in
      ("people", "committees", "tasks", "meetings", "lessons", "documents", "mentions")), str(s))
s, d = call("GET", "/api/uncon/hub/export", token="")
check("export needs a session", s == 401, f"{s}")

print("\nFAILED" if check.failed else "\nAll passed")
sys.exit(1 if check.failed else 0)
