"""Checks for the Memories page API (D094). Run against a local server with an empty D1:

    python3 test_memories.py http://localhost:8788

The server needs SUBMIT_PASSWORD=testpw, UNCON_COMMITTEE_PASSWORD=committeepw,
UNCON_HUB_KEY=local-test-key-0123456789abcdefghij and Cloudflare's always-pass
Turnstile secret, as in uncon-pipeline/README.md.
"""

import json
import sys
import urllib.error
import urllib.request

BASE = sys.argv[1].rstrip("/")
KEY = "local-test-key-0123456789abcdefghij"
failed = 0


def call(path, body=None, auth=""):
    req = urllib.request.Request(
        BASE + path, method="GET" if body is None else "POST",
        data=None if body is None else json.dumps(body).encode(),
        headers={"Content-Type": "application/json", "Origin": BASE, **({"Authorization": auth} if auth else {})})
    try:
        with urllib.request.urlopen(req, timeout=30) as res:
            return res.status, json.loads(res.read() or b"{}")
    except urllib.error.HTTPError as e:
        try:
            return e.code, json.loads(e.read() or b"{}")
        except ValueError:
            return e.code, {}


def check(name, ok, detail=""):
    global failed
    print(("PASS " if ok else "FAIL ") + name + ("" if ok else "  " + detail))
    failed += 0 if ok else 1


def hub(table, action, **kw):
    s, d = call("/api/uncon/hub/items", {"table": table, "action": action, "actor": actor, **kw}, "Key " + KEY)
    assert s == 200, (s, d)
    return d["item"]


s, d = call("/api/uncon/memories/login", {"password": "nope", "cf-turnstile-response": "x"})
check("wrong password refused", s == 401, f"{s} {d}")
s, d = call("/api/uncon/memories/login", {"password": "committeepw", "cf-turnstile-response": "x"})
check("the committee password is not the gaggle password", s == 401, f"{s} {d}")
s, d = call("/api/uncon/memories/login", {"password": "testpw", "cf-turnstile-response": "x"})
check("gaggle password accepted", s == 200 and d.get("token"), f"{s} {d}")
ME = "Bearer " + d.get("token", "")

s, d = call("/api/uncon/memories/list")
check("list needs the password", s == 401, f"{s}")
s, d = call("/api/uncon/hub/login", {"password": "committeepw", "cf-turnstile-response": "x"})
s2, _ = call("/api/uncon/memories/list", auth="Bearer " + d.get("token", ""))
check("a planning page session does not open Memories", s2 == 401, f"{s2}")
s3, _ = call("/api/uncon/hub/state", auth=ME)
check("a Memories session does not open the planning page", s3 == 401, f"{s3}")

s, st = call("/api/uncon/hub/state", auth="Key " + KEY)
people = st["people"]
if not people:
    call("/api/uncon/hub/items", {"table": "people", "action": "create", "actor": 0, "values": {"name": "Nora", "handle": "Nora"}}, "Key " + KEY)
    s, st = call("/api/uncon/hub/state", auth="Key " + KEY)
actor = st["people"][0]["id"]
shown = hub("memorial", "create", values={"name": "Zelda Remembered", "gaggle": "Testville", "dates": "1930 to 2022", "tribute": "She sang loudest.", "status": "complete"})
hidden = hub("memorial", "create", values={"name": "Not Ready Yet", "gaggle": "Testville", "status": "name_only"})

s, d = call("/api/uncon/memories/list", auth=ME)
names = [g["name"] for g in d.get("grannies", [])]
check("only finished entries are listed", s == 200 and "Zelda Remembered" in names and "Not Ready Yet" not in names, f"{s} {names}")
check("no notes or status leave the tracker", all(set(g) == {"id", "name", "gaggle", "dates", "tribute", "headshot"} for g in d["grannies"]), str(d["grannies"][:1]))

long_text = "First line.\n\nSecond paragraph. " + "word " * 3000
s, d = call("/api/uncon/memories/save", {"memorial_id": shown["id"], "name": "Granny One", "text": long_text}, ME)
check("a memory is saved", s == 200 and d.get("id"), f"{s} {d}")
first = d.get("id")
s, d = call("/api/uncon/memories/save", {"memorial_id": shown["id"], "name": "Granny One", "text": long_text}, ME)
check("the same memory sent twice is kept once", s == 200 and d.get("id") == first, f"{s} {d}")
s, d = call("/api/uncon/memories/save", {"memorial_id": shown["id"], "name": "Granny Two", "text": "<b>She</b> baked & marched."}, ME)
second = d.get("id")
s, d = call("/api/uncon/memories/save", {"memorial_id": shown["id"], "name": "", "text": "x"}, ME)
check("a memory needs a name", s == 400, f"{s}")
s, d = call("/api/uncon/memories/save", {"memorial_id": shown["id"], "name": "x", "text": "  "}, ME)
check("a memory needs words", s == 400, f"{s}")
s, d = call("/api/uncon/memories/save", {"memorial_id": hidden["id"], "name": "x", "text": "y"}, ME)
check("no memories for an entry that is not shown", s == 404, f"{s}")
s, d = call("/api/uncon/memories/save", {"memorial_id": shown["id"], "name": "x", "text": "y"})
check("saving needs the password", s == 401, f"{s}")

s, d = call("/api/uncon/memories/list", auth=ME)
mem = d["memories"]
check("newest memory first", [m["id"] for m in mem] == [second, first], str([m["id"] for m in mem]))
check("long memories and paragraphs are kept whole", mem[1]["text"] == long_text.strip(), str(len(mem[1]["text"])))
check("angle brackets are stored as typed", mem[0]["text"] == "<b>She</b> baked & marched.", mem[0]["text"])

base = mem[0]["updated_at"]
s, d = call("/api/uncon/memories/save", {"id": second, "base": base, "name": "Granny Two", "text": "She baked and marched."}, ME)
check("any granny can edit a memory", s == 200, f"{s} {d}")
s, d = call("/api/uncon/memories/save", {"id": second, "base": base, "name": "Granny Two", "text": "Overwrite!"}, ME)
check("an edit from an old copy is refused", s == 409 and d.get("conflict"), f"{s} {d}")
s, d = call("/api/uncon/memories/list", auth=ME)
check("the edit shows and the order holds", d["memories"][0]["text"] == "She baked and marched." and d["memories"][0]["updated_at"] > d["memories"][0]["created_at"], str(d["memories"][0]))

s, ex = call("/api/uncon/hub/export", auth="Key " + KEY)
check("the backup holds the memories", len(ex.get("memories", [])) == 2, str(len(ex.get("memories", []))))
check("the backup holds the wording an edit replaced", [v["text"] for v in ex.get("memory_versions", [])] == ["<b>She</b> baked & marched."], str(ex.get("memory_versions")))
s, d = call("/api/uncon/hub/items", {"table": "memories", "action": "update", "actor": actor, "id": first, "base": 0, "values": {"text": "x"}}, "Key " + KEY)
check("the planning page cannot write memories", s >= 400, f"{s} {d}")

s, d = call("/api/uncon/memories/remove", {"id": first}, ME)
check("a granny's session cannot remove a memory", s == 401, f"{s}")
s, d = call("/api/uncon/memories/remove", {"id": first}, "Key " + KEY)
s2, d2 = call("/api/uncon/memories/list", auth=ME)
check("the Web Granny's key takes a memory down", s == 200 and [m["id"] for m in d2["memories"]] == [second], f"{s} {d}")
s, d = call("/api/uncon/memories/remove", {"id": first, "restore": True}, "Key " + KEY)
s2, d2 = call("/api/uncon/memories/list", auth=ME)
check("and can put it back", s == 200 and len(d2["memories"]) == 2, f"{s} {d}")

s, d = call(f"/api/uncon/memories/photo?id={shown['id']}", auth=ME)
check("no photo yet answers 404", s == 404, f"{s}")
s, d = call(f"/api/uncon/memories/photo?id={shown['id']}")
check("a photo needs the password", s == 401, f"{s}")

hub("memorial", "update", id=shown["id"], base=shown["updated_at"], values={"status": "asked"})
s, d = call("/api/uncon/memories/list", auth=ME)
check("an entry taken back out of 'complete' disappears with its memories", not d["grannies"] and not d["memories"], str(d))

print("\nAll passed" if not failed else f"\n{failed} FAILED")
sys.exit(1 if failed else 0)
