"""Apply a "HUB PACKET" to the UnCon Planning Hub and print the receipt.

Packets come from the Web Granny's note-reading session (see D093). One packet
per file or on stdin. Every item carries a ref; one already applied is skipped
by the hub, so running a packet twice is harmless.

    python3 apply_packet.py packet.md --via "from the Dec 29 meeting notes" [--as Steph] [--dry-run]

Anything that cannot be applied cleanly is skipped with the reason. Nothing is guessed.
"""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "worker"))
import hub  # noqa: E402


def parse(text: str) -> dict:
    """'key: value' lines; values may contain colons, so this is not YAML."""
    m = re.search(r"HUB PACKET\n(.*?)END PACKET", text, re.S)
    if not m:
        raise SystemExit("No HUB PACKET ... END PACKET block found.")
    pk, items, cur, block = {}, [], None, None
    for line in m.group(1).split("\n"):
        if block and (line.startswith("    ") or not line.strip()):
            cur[block] += line[4:] + "\n"
            continue
        block = None
        if not line.strip():
            continue
        k = re.match(r"^(- |  )?([a-z_-]+):\s?(.*)$", line)
        if not k:
            raise SystemExit("Cannot read this line: " + line)
        lead, key, value = k.groups()
        if lead is None:
            pk[key] = value.strip()
            continue
        if lead == "- ":
            cur = {}
            items.append(cur)
        if value.strip() == "|":
            cur[key], block = "", key
        else:
            cur[key] = value.strip()
    pk["items"] = [{k: v.strip() for k, v in it.items()} for it in items]
    return pk


class Skip(Exception):
    pass


def one(items: list[dict], what: str) -> dict:
    if not items:
        raise Skip(f"no {what} matches")
    if len(items) > 1:
        raise Skip(f"{len(items)} {what}s match")
    return items[0]


def apply(pk: dict, via: str, actor_name: str, dry: bool) -> dict:
    st = hub.state()
    people = {p["name"].lower(): p for p in st["people"]}
    people.update({p["handle"].lower(): p for p in st["people"]})
    if actor_name.lower() not in people:
        raise SystemExit(f"Nobody called {actor_name} in the hub.")
    actor = people[actor_name.lower()]["id"]
    rec = {"applied": [], "skipped": [], "questions": []}

    def who(name):
        if not name:
            return None
        if name.lower() not in people:
            raise Skip(f"nobody called {name!r}")
        return people[name.lower()]["id"]

    def committee(name):
        if not name or name == "General":
            return None
        return one([c for c in st["committees"] if c["name"].lower() == name.lower()], f"subcommittee {name!r}")["id"]

    def write(table, action, ref, **kw):
        if dry:
            return {"dry": True}
        d = hub.write(table, action, actor, ref=ref, via=via, **kw)
        if d.get("conflict"):
            raise Skip("someone changed it at the same moment; send it again")
        return d

    for it in pk["items"]:
        ref, typ = it.get("ref", ""), it.get("type", "")
        n = ref.rsplit("-", 1)[-1]
        try:
            if not ref:
                raise Skip("no ref")
            if typ == "question":
                rec["questions"].append(f"{n}: {it.get('text', '')}")
                continue
            if not dry:
                st = hub.state()
            if typ == "meeting":
                values = {k: it[k] for k in ("date", "time", "title", "zoom", "agenda", "notes") if k in it}
                old = [m for m in st["meetings"] if m["date"] == it["date"]]
                if old:  # add to the meeting already on file; never a second one
                    m = old[0]
                    d = write("meetings", "update", ref, id=m["id"], base=m["updated_at"], values=values)
                else:
                    if "zoom" not in values:  # a new meeting gets the usual link from the Links page
                        usual = next((l["url"] for l in st.get("links", []) if "zoom" in l["title"].lower()), "")
                        if usual:
                            values["zoom"] = usual
                    d = write("meetings", "create", ref, values=values)
            elif typ == "decision":
                if it.get("status") != "settled":
                    raise Skip("not marked settled")
                mid = next((m["id"] for m in st["meetings"] if m["date"] == it.get("date")), None)
                d = write("decisions", "create", ref, values={
                    "text": it["text"], "date": it.get("date", ""), "committee_id": committee(it.get("committee")), "meeting_id": mid})
            elif typ == "task":
                d = write("tasks", "create", ref, values={
                    "title": it["title"], "notes": it.get("notes", ""), "committee_id": committee(it.get("committee")),
                    "owner_id": who(it.get("owner")), "due": it.get("due", "")})
            elif typ == "update":
                t = re.match(r'^(task|decision|lesson|document)\s+"(.+)"$', it.get("target", ""))
                if not t:
                    raise Skip('target should read: task "exact title"')
                table = {"task": "tasks", "decision": "decisions", "lesson": "lessons", "document": "documents"}[t.group(1)]
                field = "title" if table in ("tasks", "documents") else "text"
                row = one([r for r in st[table] if r[field].strip().lower() == t.group(2).strip().lower()], t.group(1))
                change = it.get("change", "")
                base = {"id": row["id"], "base": row["updated_at"]}
                if change == "remove":
                    d = write(table, "archive", ref, **base)
                else:
                    if table != "tasks" and not change.startswith("retitle "):
                        raise Skip(f"cannot '{change}' a {t.group(1)}")
                    if change == "done":
                        values = {"done": True}
                    elif change == "reopen":
                        values = {"done": False}
                    elif change.startswith("due "):
                        values = {"due": change[4:].strip()}
                    elif change.startswith("owner "):
                        values = {"owner_id": who(change[6:].strip())}
                    elif change.startswith("retitle "):
                        values = {field: change[8:].strip().strip('"')}
                    else:
                        raise Skip(f"unknown change {change!r}")
                    if it.get("note") and table == "tasks":
                        values["notes"] = (row["notes"] + "\n" + it["note"]).strip()
                    d = write(table, "update", ref, **base, values=values)
            elif typ == "person":
                d = write("people", "create", ref, values={"name": it["name"], "handle": it["handle"].lstrip("@")})
            elif typ == "committee_note":
                c = one([c for c in st["committees"] if c["name"].lower() == it["committee"].lower()], "subcommittee")
                d = write("committees", "update", ref, id=c["id"], base=c["updated_at"],
                          values={"notes": (c["notes"] + "\n" + it["text"]).strip()})
            elif typ == "document":
                old = [x for x in st["documents"] if x["title"].lower() == it["title"].lower()]
                values = {k: it[k] for k in ("title", "about", "url") if k in it}
                if it.get("year"):
                    values["year"] = int(it["year"])
                if old:
                    d = write("documents", "update", ref, id=old[0]["id"], base=old[0]["updated_at"], values=values)
                else:
                    d = write("documents", "create", ref, values=values)
            elif typ == "gaggle":
                values = {k: it[k] for k in ("status", "note") if k in it}
                found = [x for x in st["gaggles"] if x["name"].lower() == it["name"].lower()]
                if not found and it.get("add") == "yes":  # a gaggle the site's directory does not list
                    d = write("gaggles", "create", ref, values={"name": it["name"], **values})
                else:
                    g = one(found, f"gaggle {it['name']!r}")
                    d = write("gaggles", "update", ref, id=g["id"], base=g["updated_at"], values=values)
            elif typ == "volunteer":
                old = [x for x in st["volunteers"] if x["name"].lower() == it["name"].lower()]
                values = {k: it[k] for k in ("name", "email", "gaggle", "offered", "status", "notes") if k in it}
                if old:
                    d = write("volunteers", "update", ref, id=old[0]["id"], base=old[0]["updated_at"], values=values)
                else:
                    d = write("volunteers", "create", ref, values=values)
            elif typ == "nomination":
                old = [x for x in st["nominations"] if x["nominee"].lower() == it["nominee"].lower()]
                values = {k: it[k] for k in ("nominee", "gaggle", "status", "bio", "notes") if k in it}
                if old:
                    d = write("nominations", "update", ref, id=old[0]["id"], base=old[0]["updated_at"], values=values)
                else:
                    d = write("nominations", "create", ref, values=values)
            elif typ == "memorial":
                old = [x for x in st["memorial"] if x["name"].lower() == it["name"].lower()]
                values = {k: it[k] for k in ("name", "gaggle", "dates", "status", "tribute", "notes") if k in it}
                for flag in ("has_photo", "photo2", "photo_small"):
                    if flag in it:
                        values[flag] = it[flag].lower() in ("yes", "true", "1")
                if old:
                    d = write("memorial", "update", ref, id=old[0]["id"], base=old[0]["updated_at"], values=values)
                else:
                    d = write("memorial", "create", ref, values=values)
            elif typ == "session":
                old = [x for x in st["sessions"] if x["title"].lower() == it["title"].lower() and x["day"] == it.get("day")]
                values = {k: it[k] for k in ("title", "day", "start", "kind", "host", "room", "status", "notes") if k in it}
                if it.get("minutes"):
                    values["minutes"] = int(it["minutes"])
                if "committee" in it:
                    values["committee_id"] = committee(it["committee"])
                if old:
                    d = write("sessions", "update", ref, id=old[0]["id"], base=old[0]["updated_at"], values=values)
                else:
                    d = write("sessions", "create", ref, values=values)
            elif typ in ("open_question", "parking"):
                d = write("questions", "create", ref, values={
                    "text": it["text"], "kind": "open" if typ == "open_question" else "parking",
                    "committee_id": committee(it.get("committee"))})
            elif typ == "lesson":
                doc = None
                if it.get("document"):
                    doc = one([x for x in st["documents"] if x["title"].lower() == it["document"].lower()], "document")["id"]
                d = write("lessons", "create", ref, values={
                    "text": it["text"], "topic": it.get("topic", ""), "applies": it.get("applies", "both"),
                    "committee_id": committee(it.get("committee")), "document_id": doc})
            else:
                raise Skip(f"unknown type {typ!r}")
            note = " (already applied)" if d.get("skipped") else ""
            if d.get("made"):
                note += f" (made {len(d['made'])} to-dos)"
            if d.get("unknown"):
                note += f" (no one called {', '.join('@' + u for u in d['unknown'])})"
            rec["applied"].append(n + note)
        except Skip as e:
            rec["skipped"].append(f"{n} ({e})")
        except (KeyError, hub.HubError) as e:
            rec["skipped"].append(f"{n} ({'missing ' + str(e) if isinstance(e, KeyError) else e})")
    return rec


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("file", nargs="?", help="packet file; stdin if left out")
    ap.add_argument("--via", required=True, help='where it came from, e.g. "from the Dec 29 meeting notes"')
    ap.add_argument("--as", dest="actor", default="Steph")
    ap.add_argument("--dry-run", action="store_true")
    a = ap.parse_args()
    pk = parse(Path(a.file).read_text(encoding="utf-8") if a.file else sys.stdin.read())
    rec = apply(pk, a.via, a.actor, a.dry_run)
    print(f"HUB RECEIPT for {pk.get('packet', '?')}{' (DRY RUN, nothing written)' if a.dry_run else ''}")
    print("applied:", ", ".join(rec["applied"]) or "none")
    print("skipped:", "; ".join(rec["skipped"]) or "none")
    print("questions:", "none" if not rec["questions"] else "")
    for q in rec["questions"]:
        print("  " + q)
    return 0


if __name__ == "__main__":
    sys.exit(main())
