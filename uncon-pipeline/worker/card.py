"""Render the opening title card for an UnCon video.

Step 4 of the UnCon video pipeline. The card is drawn with Pillow, never with
ffmpeg drawtext, so apostrophes, quotes and accents in gaggle names and song
titles are just text. ffmpeg only turns the finished PNG into a short clip
with fades and a silent audio track, encoded exactly like normalize.py's
output so the two join cleanly.

Usage:
    python3 card.py out.png --kind show_and_tell --gaggle "Santa Fe" \
        --title "Song Title" [--tune "Tune Name"] [--clip out.mp4]
"""

from __future__ import annotations

import argparse
import json
import sys
from dataclasses import dataclass
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFont, ImageOps

from normalize import AUDIO_ENCODE, AUDIO_RATE, FPS, HEIGHT, TAG_709, VIDEO_ENCODE, WIDTH, _ffmpeg
from probe import KINDS

HERE = Path(__file__).resolve().parent
FONT_DISPLAY = HERE / "fonts" / "RumRaisin-Regular.ttf"
FONT_BODY = HERE / "fonts" / "NunitoSans-Variable.ttf"
LOGO = HERE / "assets" / "logo-default.png"          # the historical umbrella granny
LOGO_UPDATED = HERE / "assets" / "logo-updated.png"  # the marching granny
GAGGLE_LOGOS = HERE / "assets" / "gaggle-logos"  # filled by ../sync_logos.py
LOGO_BOX = (150, 130, 560, 820)  # x, y, width, height of the space left of the text
MAX_UPSCALE = 2.5  # a small logo is enlarged this much at most, then sits smaller

EVENT = "UnCon 2027"
ORG = "International Raging Grannies"
CARD_SECONDS = 4.0
FADE_SECONDS = 0.5

# Site palette (src/styles/global.css).
PAPER = "#fffdf8"
INK = "#422a69"
INK_SOFT = "#57228C"
RED = "#E22A2C"
MUSTARD = "#E8C547"
TEXT = "#2C2A22"
TEXT_SOFT = "#5C584A"
ON_DARK = "#F5F4E6"
LILAC = "#d0bce3"

KIND_LABEL = {
    "show_and_tell": "Show and Tell",
    "memorial": "Memorial",
    "speaker": "Speaker",
    "workshop": "Workshop",
}


@dataclass
class Theme:
    bg: str
    logo_tint: str | None  # None = logo's own purple
    eyebrow: str
    headline: str
    body: str
    sub: str
    rule: str
    event: str


LIGHT = Theme(PAPER, None, RED, INK, TEXT, TEXT_SOFT, MUSTARD, RED)
DARK = Theme(INK, ON_DARK, LILAC, ON_DARK, ON_DARK, LILAC, MUSTARD, MUSTARD)


def gaggle_display_name(gaggle: str) -> str:
    """'Santa Fe' -> 'Santa Fe Raging Grannies'. Names that already say who
    they are (or have their own name, like a French gaggle) pass through."""
    g = " ".join(gaggle.split())
    if not g:
        return ""
    low = g.lower()
    if "grann" in low or "mémé" in low or "meme" in low:
        return g
    return f"{g} Raging Grannies"


# Words that stay lowercase inside a title (never first or last).
SMALL_WORDS = {"a", "an", "and", "as", "at", "but", "by", "for", "in", "nor",
               "of", "on", "or", "the", "to", "vs", "via"}


def fix_case(text: str) -> str:
    """Title-case a title that was typed entirely in lowercase.

    Anything with a capital letter in it is left exactly as typed: the
    granny chose that, and it may hold an acronym (ICE, NRA) or a French
    title that title case would get wrong.
    """
    text = " ".join(text.split())
    if not text or text != text.lower() or not any(c.isalpha() for c in text):
        return text

    def cap(word: str) -> str:
        # First letter of each hyphenated part; leave the rest alone.
        parts = []
        for part in word.split("-"):
            i = next((n for n, c in enumerate(part) if c.isalpha()), None)
            if i is not None:
                part = part[:i] + part[i].upper() + part[i + 1:]
                # Irish names: o'brien -> O'Brien (but l'eau stays L'eau).
                if part[i:i + 2] in ("O'", "O\u2019") and part[i + 2:i + 3].isalpha():
                    part = part[:i + 2] + part[i + 2].upper() + part[i + 3:]
            parts.append(part)
        return "-".join(parts)

    words = text.split(" ")
    last = len(words) - 1
    return " ".join(
        w if 0 < i < last and w.strip("\"\u201c\u201d'\u2019(),.:;!?") in SMALL_WORDS else cap(w)
        for i, w in enumerate(words)
    )


def _tidy(text: str) -> str:
    """Collapse whitespace and turn typewriter apostrophes into real ones."""
    return " ".join(text.split()).replace("'", "\u2019")


def card_text(kind: str, gaggle: str, title: str, tune: str = "", who: str = "") -> dict:
    """Per-kind wording: eyebrow, headline, body line, small line.

    `who` is the gaggle's full display name from the directory, used as is;
    without it the name is built from `gaggle`.
    """
    who = _tidy(who or gaggle_display_name(gaggle))
    title = _tidy(fix_case(title))
    tune = _tidy(fix_case(tune))
    if kind == "show_and_tell":
        return {
            "eyebrow": ORG,
            "headline": who or title,
            "body": f"“{title}”" if title and who else "",
            "sub": f"To the tune of “{tune}”" if tune else "",
        }
    if kind == "memorial":
        return {"eyebrow": "In loving memory", "headline": title or who,
                "body": who if title else "", "sub": ""}
    # speaker, workshop
    return {"eyebrow": ORG, "headline": title or who,
            "body": who if title else "", "sub": ""}


def _font(path: Path, size: int, weight: int | None = None) -> ImageFont.FreeTypeFont:
    f = ImageFont.truetype(str(path), size)
    if weight is not None:
        axes = f.get_variation_axes()
        values = []
        for ax in axes:
            name = ax["name"]
            name = name.decode() if isinstance(name, bytes) else name
            values.append(weight if name.lower() == "weight" else ax["default"])
        f.set_variation_by_axes(values)
    return f


def _wrap(draw: ImageDraw.ImageDraw, text: str, font, max_w: int) -> list[str]:
    lines, cur = [], ""
    for word in text.split():
        trial = f"{cur} {word}".strip()
        if cur and draw.textlength(trial, font=font) > max_w:
            lines.append(cur)
            cur = word
        else:
            cur = trial
    if cur:
        lines.append(cur)
    return lines


def _fit(draw, text, path, max_w, max_lines, start, floor, weight=None):
    """Largest size at which `text` wraps into max_lines within max_w."""
    size = start
    while True:
        font = _font(path, size, weight)
        lines = _wrap(draw, text, font, max_w)
        fits = len(lines) <= max_lines and all(
            draw.textlength(ln, font=font) <= max_w for ln in lines
        )
        if fits or size <= floor:
            if not fits:  # still too long at the floor: trim with an ellipsis
                lines = lines[:max_lines]
                last = lines[-1]
                while last and draw.textlength(last + "…", font=font) > max_w:
                    last = last[:-1].rstrip()
                lines[-1] = last + "…"
            return font, lines
        size -= 4


def _tracked(draw, xy, text, font, fill, tracking):
    x, y = xy
    for ch in text:
        draw.text((x, y), ch, font=font, fill=fill)
        x += draw.textlength(ch, font=font) + tracking


def gaggle_logo(gaggle: str) -> Path | None:
    """The logo file for a gaggle that chose something other than the
    historical default on its subsite: its own picture, or the updated logo."""
    try:
        index = json.loads((GAGGLE_LOGOS / "index.json").read_text())
    except (OSError, ValueError):
        return None
    name = index.get(" ".join(gaggle.split()).lower())
    if name == "@updated":
        return LOGO_UPDATED
    path = GAGGLE_LOGOS / name if name else None
    return path if path and path.is_file() else None


def _one_colour(logo: Image.Image) -> bool:
    """True for line art in a single colour on a clear background, which can
    be recoloured for the dark card."""
    small = logo.resize((64, 64))
    raw = small.tobytes()
    solid = [raw[i:i + 3] for i in range(0, len(raw), 4) if raw[i + 3] > 200]
    if not solid or len(solid) > 64 * 64 * 0.9:
        return False
    mean = [sum(c[i] for c in solid) / len(solid) for i in range(3)]
    return max(abs(c[i] - mean[i]) for c in solid for i in range(3)) < 40


def _logo(theme: Theme, path: Path) -> Image.Image:
    """The logo, sized to fit LOGO_BOX and made to sit well on this theme."""
    _, _, box_w, box_h = LOGO_BOX
    logo = ImageOps.exif_transpose(Image.open(path)).convert("RGBA")
    clear = logo.getchannel("A").getextrema()[0] < 250  # has see-through parts
    if clear:
        logo = logo.crop(logo.getchannel("A").getbbox())
    dark = theme.logo_tint is not None
    chip = dark and not (clear and _one_colour(logo))  # full-colour art on the dark card
    pad = 36 if chip else 0
    scale = min((box_w - 2 * pad) / logo.width, (box_h - 2 * pad) / logo.height, MAX_UPSCALE)
    logo = logo.resize((max(1, round(logo.width * scale)), max(1, round(logo.height * scale))),
                       Image.LANCZOS)
    if chip:
        out = Image.new("RGBA", (logo.width + 2 * pad, logo.height + 2 * pad), (0, 0, 0, 0))
        ImageDraw.Draw(out).rounded_rectangle((0, 0, out.width - 1, out.height - 1), 28, fill="#ffffff")
        out.alpha_composite(logo, (pad, pad))
        return out
    if dark:
        solid = Image.new("RGBA", logo.size, theme.logo_tint)
        solid.putalpha(logo.getchannel("A"))
        return solid
    if not clear:
        # A picture with its own white background: let the white take the
        # card's colour so no box shows.
        flat = ImageChops.multiply(logo.convert("RGB"), Image.new("RGB", logo.size, theme.bg))
        return flat.convert("RGBA")
    return logo


def render_card(kind: str, gaggle: str, title: str, tune: str = "", who: str = "") -> Image.Image:
    if kind not in KINDS:
        raise ValueError(f"unknown kind {kind!r}")
    theme = DARK if kind == "memorial" else LIGHT
    text = card_text(kind, gaggle, title, tune, who)

    img = Image.new("RGB", (WIDTH, HEIGHT), theme.bg)
    d = ImageDraw.Draw(img)

    logo = _logo(theme, gaggle_logo(gaggle) or LOGO)
    bx, by, bw, bh = LOGO_BOX
    img.paste(logo, (bx + (bw - logo.width) // 2, by + (bh - logo.height) // 2), logo)

    x0, x1 = 800, WIDTH - 130
    max_w = x1 - x0

    f_eyebrow = _font(FONT_BODY, 32, 800)
    f_head, head = _fit(d, text["headline"], FONT_DISPLAY, max_w, 3, 124, 64)
    f_body, body = (
        _fit(d, text["body"], FONT_BODY, max_w, 2, 60, 40, 700) if text["body"] else (None, [])
    )
    f_sub, sub = (
        _fit(d, text["sub"], FONT_BODY, max_w, 2, 40, 30, 400) if text["sub"] else (None, [])
    )
    f_event = _font(FONT_DISPLAY, 72)
    f_kind = _font(FONT_BODY, 36, 700)

    def lh(font, factor=1.12):
        return round(font.size * factor)

    # Measure the stack so it can be centred vertically.
    blocks = [("eyebrow", lh(f_eyebrow) + 26)]
    blocks.append(("head", lh(f_head, 1.05) * len(head) + 30))
    if body:
        blocks.append(("body", lh(f_body) * len(body) + 12))
    if sub:
        blocks.append(("sub", lh(f_sub) * len(sub) + 12))
    blocks.append(("rule", 36 + 8 + 40))
    blocks.append(("event", lh(f_event)))
    y = (HEIGHT - sum(h for _, h in blocks)) // 2

    for name, h in blocks:
        if name == "eyebrow":
            _tracked(d, (x0, y), text["eyebrow"].upper(), f_eyebrow, theme.eyebrow, 5)
        elif name == "head":
            for i, ln in enumerate(head):
                d.text((x0, y + i * lh(f_head, 1.05)), ln, font=f_head, fill=theme.headline)
        elif name == "body":
            for i, ln in enumerate(body):
                d.text((x0, y + i * lh(f_body)), ln, font=f_body, fill=theme.body)
        elif name == "sub":
            for i, ln in enumerate(sub):
                d.text((x0, y + i * lh(f_sub)), ln, font=f_sub, fill=theme.sub)
        elif name == "rule":
            d.rounded_rectangle((x0, y + 36, x0 + 220, y + 44), radius=4, fill=theme.rule)
        elif name == "event":
            d.text((x0, y), EVENT, font=f_event, fill=theme.event)
            ex = x0 + d.textlength(EVENT, font=f_event) + 28
            label = KIND_LABEL[kind]
            # Baseline-align the kind label with the event name.
            ky = y + f_event.getbbox(EVENT)[3] - f_kind.getbbox(label)[3]
            d.text((ex, ky), label, font=f_kind, fill=theme.sub)
        y += h
    return img


def card_clip(png: str | Path, dst: str | Path, seconds: float = CARD_SECONDS) -> None:
    """PNG -> clip with fades and silent stereo audio, in the house format."""
    out_start = seconds - FADE_SECONDS
    _ffmpeg([
        "-loop", "1", "-framerate", str(FPS), "-t", str(seconds), "-i", str(png),
        "-f", "lavfi", "-t", str(seconds), "-i", f"anullsrc=r={AUDIO_RATE}:cl=stereo",
        "-vf", (
            f"scale={WIDTH}:{HEIGHT}:out_color_matrix=bt709:out_range=tv,"
            f"fade=t=in:st=0:d={FADE_SECONDS},fade=t=out:st={out_start}:d={FADE_SECONDS},"
            f"format=yuv420p,setsar=1,{TAG_709}"
        ),
        "-map", "0:v:0", "-map", "1:a:0",
        *VIDEO_ENCODE, *AUDIO_ENCODE,
        "-t", str(seconds), "-movflags", "+faststart",
        str(dst),
    ])


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("png")
    ap.add_argument("--kind", choices=KINDS, default="show_and_tell")
    ap.add_argument("--gaggle", default="")
    ap.add_argument("--title", default="")
    ap.add_argument("--tune", default="")
    ap.add_argument("--clip", help="also write the card as a video clip here")
    args = ap.parse_args()
    render_card(args.kind, args.gaggle, args.title, args.tune).save(args.png)
    if args.clip:
        card_clip(args.png, args.clip)
    return 0


if __name__ == "__main__":
    sys.exit(main())
