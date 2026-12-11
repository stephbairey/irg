"""YouTube title and description for a submission.

Used two ways: written into report.json for a manual YouTube Studio upload,
and (once the API audit passes) sent with videos.insert.

Never includes the submitter's name or email.
"""

from __future__ import annotations

from card import EVENT, KIND_LABEL, fix_case, gaggle_display_name

SITE = "https://raginggrannies.org"
EVENT_LINE = "Shared at the International Raging Grannies UnCon, June 2027."
TITLE_MAX = 100  # YouTube's limit
DESCRIPTION_MAX = 4900


def _clean(text: str) -> str:
    # YouTube rejects angle brackets in titles and descriptions.
    return " ".join((text or "").replace("<", "").replace(">", "").split())


def _fit_title(main: str, suffix: str) -> str:
    room = TITLE_MAX - len(suffix) - 1
    if len(main) > room:
        main = main[: room - 1].rstrip(" ,;:") + "…"
    return f"{main} {suffix}"


def youtube_text(meta: dict) -> dict:
    """meta: the submission fields (kind, gaggle, gaggle_display, title, ...)."""
    kind = meta["kind"]
    who = _clean(meta.get("gaggle_display") or gaggle_display_name(meta.get("gaggle", "")))
    title = fix_case(_clean(meta.get("title", "")))
    tune = fix_case(_clean(meta.get("tune", "")))
    writers = fix_case(_clean(meta.get("songwriters", "")))
    blurb = "\n".join(_clean(line) for line in (meta.get("description") or "").split("\n")).strip()
    suffix = f"({EVENT} {KIND_LABEL[kind]})"

    if kind == "show_and_tell":
        yt_title = _fit_title(f"{who}: {title}" if who else title, suffix)
        first = f"{who} perform “{title}”" if who else f"“{title}”"
        if tune:
            first += f" to the tune of “{tune}”"
        lines = [first + "."]
        if writers:
            lines.append(f"Words by {writers}.")
    elif kind == "memorial":
        yt_title = _fit_title(f"Remembering {title}", suffix)
        lines = [f"Remembering {title}" + (f", {who}." if who else ".")]
    else:  # speaker, workshop
        yt_title = _fit_title(title, suffix)
        lines = [f"{title}" + (f", from {who}." if who else ".")]

    parts = [" ".join(lines + [EVENT_LINE])]
    if blurb:
        parts.append(blurb)
    lyrics = (meta.get("lyrics") or "").replace("<", "").replace(">", "").strip()
    if kind == "show_and_tell" and lyrics:
        parts.append("LYRICS\n" + lyrics)
    parts.append(f"International Raging Grannies: {SITE}")
    description = "\n\n".join(parts)
    if len(description) > DESCRIPTION_MAX:
        description = description[: DESCRIPTION_MAX - 1].rstrip() + "…"

    return {"title": yt_title, "description": description, "playlist": KIND_LABEL[kind]}
