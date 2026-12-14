"""Fetch each gaggle's own logo from its subsite, for the title cards.

Each subsite's home page says which logo the gaggle chose in Appearance >
Gaggle Settings (<meta name="irg:logo">): the historical one, the updated one
or its own, whose picture is in the page's JSON-LD. This reads every subsite
in data/subsites.json, downloads each custom logo into
worker/assets/gaggle-logos/<slug>.<ext> and rewrites index.json there, which
maps a gaggle's name (as the upload form sends it) to its file, or to
"@updated" for the built-in updated logo. Gaggles on the historical logo are
not listed: it is the cards' default. Logos no longer published are removed.

Run it from anywhere, then look at the changes and commit them:

    python3 uncon-pipeline/sync_logos.py

Standard library only.
"""

from __future__ import annotations

import json
import re
import sys
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
OUT = Path(__file__).resolve().parent / "worker" / "assets" / "gaggle-logos"
UA = {"User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/126 Safari/537.36"}
EXTS = {".png", ".jpg", ".jpeg", ".webp", ".gif"}
MAX_BYTES = 10 * 1024 * 1024


def _get(url: str) -> bytes:
    with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=30) as r:
        return r.read(MAX_BYTES + 1)


def _logo_url(html: str) -> str | None:
    for m in re.finditer(r"<script[^>]*application/ld\+json[^>]*>(.*?)</script>", html, re.S):
        try:
            stack = [json.loads(m.group(1))]
        except ValueError:
            continue
        while stack:
            node = stack.pop()
            if isinstance(node, dict):
                logo = node.get("logo")
                if isinstance(logo, dict):
                    logo = logo.get("url")
                if isinstance(logo, str) and logo.startswith("https://"):
                    return logo
                stack.extend(node.values())
            elif isinstance(node, list):
                stack.extend(node)
    return None


def _one(site: dict) -> tuple[str, str | None, bytes | None, str]:
    slug = site["slug"]
    try:
        html = _get(site["url"]).decode("utf-8", "replace")
        choice = re.search(r'<meta name="irg:logo" content="([a-z]+)"', html)
        if choice and choice.group(1) == "updated":
            return slug, "@updated", None, ""
        if choice and choice.group(1) == "historical":
            return slug, None, None, ""
        url = _logo_url(html)
        if not url:
            return slug, None, None, ""
        ext = Path(url.split("?")[0]).suffix.lower()
        if ext not in EXTS:
            return slug, None, None, f"unsupported logo type {ext}"
        # Only from the gaggle's own site.
        if not url.startswith(site["url"].rstrip("/") + "/"):
            return slug, None, None, f"logo is hosted elsewhere: {url}"
        data = _get(url)
        if len(data) > MAX_BYTES:
            return slug, None, None, "logo is over 10 MB"
        return slug, ext.replace("jpeg", "jpg"), data, ""
    except Exception as e:  # noqa: BLE001
        return slug, None, None, f"could not read the site: {str(e)[:80]}"


def main() -> int:
    sites = json.loads((REPO / "data" / "subsites.json").read_text())
    names = {g["slug"]: g["name"] for g in json.loads((REPO / "data" / "gaggle-locations.json").read_text())
             if g.get("slug")}
    OUT.mkdir(parents=True, exist_ok=True)
    with ThreadPoolExecutor(6) as pool:
        results = list(pool.map(_one, sites))

    problems = [(slug, why) for slug, _, _, why in results if why]
    if any("could not read" in why for _, why in problems):
        # Don't delete logos because a site was briefly unreachable.
        for slug, why in problems:
            print(f"  {slug}: {why}")
        print("Some sites could not be read; nothing was changed. Try again.")
        return 1

    index, keep = {}, {"index.json"}
    for slug, ext, data, _ in results:
        if ext == "@updated":
            index[names.get(slug, slug).lower()] = "@updated"
            continue
        if not data:
            continue
        name = f"{slug}{ext}"
        keep.add(name)
        path = OUT / name
        if not path.exists() or path.read_bytes() != data:
            path.write_bytes(data)
            print(f"  saved {name} ({len(data) // 1024} KB)")
        index[names.get(slug, slug).lower()] = name
    for old in OUT.iterdir():
        if old.name not in keep:
            old.unlink()
            print(f"  removed {old.name}")
    (OUT / "index.json").write_text(json.dumps(dict(sorted(index.items())), indent=2, ensure_ascii=False) + "\n")
    for slug, why in problems:
        print(f"  skipped {slug}: {why}")
    own = sum(1 for v in index.values() if v != "@updated")
    print(f"{own} custom logo(s), {len(index) - own} on the updated logo, "
          f"{len(sites) - len(index)} on the historical logo")
    return 0


if __name__ == "__main__":
    sys.exit(main())
