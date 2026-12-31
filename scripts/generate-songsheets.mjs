#!/usr/bin/env node
// Generate a US-Letter PDF songsheet for every song in the WP CPT, plus an
// editable large-type Word songsheet (D095).
// Output: public/songsheets/<slug>.pdf and public/songsheets/<slug>.docx
//
// Run standalone:  node scripts/generate-songsheets.mjs
// Runs as part of the build (prebuild hook in package.json).

import { PDFDocument, rgb } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import { existsSync, readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateRawSync } from "node:zlib";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");
const FONT_DIR = resolve(ROOT, "src/assets/fonts");
const OUT_DIR = resolve(ROOT, "public/songsheets");

// --- env -------------------------------------------------------------------

function loadEnv() {
  const env = {};
  try {
    for (const line of readFileSync(resolve(ROOT, ".env.local"), "utf8").split("\n")) {
      const m = line.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/);
      if (m) env[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
    }
  } catch {}
  return { ...env, ...process.env };
}
const env = loadEnv();
const GRAPHQL = env.PUBLIC_WP_GRAPHQL_ENDPOINT;

const CONSOLIDATED_PATH = resolve(ROOT, "data/songs-consolidated.json");

// WordPress sanitize_title()-equivalent for slug generation. ASCII-fold via
// NFKD, lowercase, collapse non-alphanumerics. Keep in sync with src/lib/songs.ts.
function slugify(s) {
  return s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function loadSongsFromJson() {
  if (!existsSync(CONSOLIDATED_PATH)) return null;
  try {
    const raw = JSON.parse(readFileSync(CONSOLIDATED_PATH, "utf8"));
    if (!Array.isArray(raw)) return null;
    return raw
      .filter((r) => r && !r.duplicate_of && typeof r.title === "string" && r.title.length > 0)
      .map((r) => ({
        title: r.title,
        // Prefer WP-assigned slug from the snapshot; derive from title only
        // for legacy records that lack the slug field.
        slug: r.slug || slugify(r.title),
        songDetails: {
          lyrics: r.lyrics || null,
          dateWrittenOrUpdated: r.date_written_or_updated || null,
        },
        date: r.date_published || null,
        songwriters: { nodes: r.songwriter ? [{ name: r.songwriter }] : [] },
        gaggles: { nodes: r.gaggle ? [{ name: r.gaggle }] : [] },
        tunes: { nodes: r.tune ? [{ name: r.tune }] : [] },
        issues: { nodes: (r.issues ?? []).map((name) => ({ name })) },
      }));
  } catch (err) {
    console.warn(`[songsheets] could not parse ${CONSOLIDATED_PATH}: ${err.message}`);
    return null;
  }
}

// --- layout constants ------------------------------------------------------

const PAGE_W = 612; // 8.5 in × 72 dpi
const PAGE_H = 792; // 11 in × 72 dpi
const MARGIN = 72; // 1 in
const CONTENT_W = PAGE_W - 2 * MARGIN;
const CONTENT_X = MARGIN;
const CONTENT_TOP = PAGE_H - MARGIN;
const CONTENT_BOTTOM = MARGIN;

const TITLE_SIZE = 18;
const TUNE_SIZE = 11;
const BODY_SIZE = 13;
const META_SIZE = 9;

const TITLE_LH = 22;
const TUNE_LH = 14;
const BODY_LH = 18;
const META_LH = 12;

const META_RESERVE = META_LH * 6 + 16; // worst case: 4 lines of meta + 2 lines of credit + a gap

// --- WP fetch --------------------------------------------------------------

async function fetchAllSongs() {
  const all = [];
  let cursor = null;
  let hasNext = true;
  while (hasNext) {
    const after = cursor ? `, after: "${cursor}"` : "";
    const q = `{
      songs(first: 100${after}) {
        pageInfo { hasNextPage endCursor }
        nodes {
          title slug date
          songDetails {
            lyrics
            dateWrittenOrUpdated
          }
          songwriters { nodes { name } }
          gaggles { nodes { name } }
          tunes { nodes { name } }
          issues { nodes { name } }
        }
      }
    }`;
    const res = await fetch(GRAPHQL, {
      method: "POST",
      headers: {
        // Explicit headers — bare POSTs from Cloudflare Pages build workers
        // get rejected with 415 by some LiteSpeed/Nixihost configs.
        "Content-Type": "application/json; charset=utf-8",
        "Accept": "application/json",
        "User-Agent": "irg-build/1.0 (+https://raginggrannies.org)",
      },
      body: JSON.stringify({ query: q }),
    });
    if (!res.ok) throw new Error(`GraphQL ${res.status} ${res.statusText}`);
    const json = await res.json();
    if (json.errors) throw new Error(`GraphQL errors: ${JSON.stringify(json.errors)}`);
    if (!json.data?.songs) {
      throw new Error(
        `GraphQL response missing data.songs — endpoint may be misconfigured. Got: ${JSON.stringify(json).slice(0, 200)}`,
      );
    }
    const data = json.data.songs;
    all.push(...data.nodes);
    hasNext = data.pageInfo.hasNextPage;
    cursor = data.pageInfo.endCursor;
  }
  return all;
}

// --- HTML → tokens ---------------------------------------------------------
// Each token is either { kind: "text", text, bold, italic, underline }
// or { kind: "br" }.

const ENTITY_MAP = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ",
  rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“",
  ndash: "–", mdash: "—", hellip: "…",
};
function decodeEntities(s) {
  return s.replace(/&(#?\w+);/g, (_, code) => {
    if (code[0] === "#") {
      const n = code[1] === "x" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : "";
    }
    return ENTITY_MAP[code] ?? "";
  });
}

function htmlToTokens(html) {
  const tokens = [];
  let i = 0;
  const stack = { bold: 0, italic: 0, underline: 0 };
  let buf = "";
  const STYLE_TAGS = {
    strong: "bold", b: "bold",
    em: "italic", i: "italic",
    u: "underline",
  };
  const BLOCK_TAGS = new Set(["p", "div", "li", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote"]);

  function flush() {
    if (!buf) return;
    const text = decodeEntities(buf).replace(/\s+/g, " ");
    if (text) {
      tokens.push({
        kind: "text",
        text,
        bold: stack.bold > 0,
        italic: stack.italic > 0,
        underline: stack.underline > 0,
      });
    }
    buf = "";
  }

  while (i < html.length) {
    const ch = html[i];
    if (ch === "<") {
      const end = html.indexOf(">", i);
      if (end === -1) {
        buf += ch;
        i++;
        continue;
      }
      const raw = html.slice(i + 1, end).trim();
      i = end + 1;
      if (raw.startsWith("!--") || raw.startsWith("!") || raw.startsWith("?")) continue;
      const isClose = raw[0] === "/";
      const tagName = (isClose ? raw.slice(1) : raw).split(/[\s/>]/)[0].toLowerCase();
      if (!tagName) continue;

      if (tagName === "br") { flush(); tokens.push({ kind: "br" }); continue; }
      if (BLOCK_TAGS.has(tagName)) { flush(); tokens.push({ kind: "br" }); continue; }

      const styleKey = STYLE_TAGS[tagName];
      if (styleKey) {
        flush();
        if (isClose) stack[styleKey] = Math.max(0, stack[styleKey] - 1);
        else stack[styleKey] += 1;
        continue;
      }
      // Unknown tag — strip it but leave a separator so adjacent text doesn't merge.
      buf += " ";
    } else {
      buf += ch;
      i++;
    }
  }
  flush();

  // Collapse runs of <br> down to at most 2 (preserve verse breaks but no huge gaps).
  const collapsed = [];
  let brRun = 0;
  for (const t of tokens) {
    if (t.kind === "br") {
      brRun++;
      if (brRun <= 2) collapsed.push(t);
    } else {
      brRun = 0;
      collapsed.push(t);
    }
  }
  while (collapsed.length && collapsed[0].kind === "br") collapsed.shift();
  while (collapsed.length && collapsed[collapsed.length - 1].kind === "br") collapsed.pop();
  return collapsed;
}

// --- token stream → wrapped lines ------------------------------------------
// Output: array of "logical lines" of segments; a logical line maps to one
// rendered visual line after wrapping (we wrap inline below). Each entry is
// either { kind: "blank" } or { kind: "line", segments: [...] }.

function pickFont(fonts, bold, italic) {
  if (bold && italic) return fonts.boldItalic;
  if (bold) return fonts.bold;
  if (italic) return fonts.italic;
  return fonts.regular;
}

function wrapTokens(tokens, fonts, size, maxWidth) {
  // Step 1: split tokens into logical lines (separated by br).
  const logical = [[]];
  for (const t of tokens) {
    if (t.kind === "br") logical.push([]);
    else logical[logical.length - 1].push(t);
  }

  // Step 2: wrap each logical line.
  const out = [];
  for (const lineTokens of logical) {
    if (lineTokens.length === 0) {
      out.push({ kind: "blank" });
      continue;
    }
    const visualLines = [[]];
    let cur = visualLines[0];
    let curW = 0;
    for (const seg of lineTokens) {
      // Tokenize text into words and runs of whitespace.
      const parts = seg.text.match(/\S+|\s+/g) || [];
      for (const part of parts) {
        const isSpace = /^\s+$/.test(part);
        const f = pickFont(fonts, seg.bold, seg.italic);
        const w = f.widthOfTextAtSize(part, size);
        if (isSpace) {
          if (cur.length === 0) continue; // drop leading spaces
          cur.push({ ...seg, text: part, font: f, width: w, isSpace: true });
          curW += w;
        } else {
          if (curW + w > maxWidth && cur.length > 0) {
            // Trim trailing space on the line we're closing.
            while (cur.length && cur[cur.length - 1].isSpace) {
              curW -= cur.pop().width;
            }
            visualLines.push([]);
            cur = visualLines[visualLines.length - 1];
            curW = 0;
          }
          cur.push({ ...seg, text: part, font: f, width: w, isSpace: false });
          curW += w;
        }
      }
    }
    // Trim trailing whitespace from final visual line of this logical line.
    while (cur.length && cur[cur.length - 1].isSpace) cur.pop();
    for (const v of visualLines) {
      out.push({ kind: "line", segments: v });
    }
  }
  return out;
}

// --- rendering -------------------------------------------------------------

function newPage(doc) {
  const page = doc.addPage([PAGE_W, PAGE_H]);
  return { page, y: CONTENT_TOP };
}

function drawSegmentLine(page, segments, x, y, size, color) {
  let cursor = x;
  for (const s of segments) {
    if (!s.text) continue;
    page.drawText(s.text, { x: cursor, y, size, font: s.font, color });
    if (s.underline && !s.isSpace) {
      page.drawLine({
        start: { x: cursor, y: y - 1.5 },
        end: { x: cursor + s.width, y: y - 1.5 },
        thickness: 0.6,
        color,
      });
    }
    cursor += s.width;
  }
}

// Owner is the songwriter(s); a group effort or unknown writer falls back to
// the gaggle. Year is the date written when known, else the publish date.
function copyrightLine(song) {
  const names = song.songwriters.nodes
    .map((w) => decodeEntities(w.name || ""))
    .filter((n) => n && !/^(unknown|anonymous)$/i.test(n));
  const gg = decodeEntities(song.gaggles.nodes[0]?.name || "").replace(/\s*\(historical\)/i, "");
  const gaggleOwner = !gg || /^unknown$/i.test(gg)
    ? "The Raging Grannies"
    : /raging grannies/i.test(gg) ? `The ${gg}` : `The ${gg} Raging Grannies`;
  const owner =
    names.length === 0 ? gaggleOwner
    : names.length === 1 ? names[0]
    : names.length === 2 ? `${names[0]} and ${names[1]}`
    : `${names.slice(0, -1).join(", ")}, and ${names[names.length - 1]}`;
  const yearOf = (d) => {
    if (!d) return null;
    const y = new Date(d).getFullYear();
    return Number.isFinite(y) && y > 1986 ? y : null;
  };
  const year = yearOf(song.songDetails.dateWrittenOrUpdated) ?? yearOf(song.date);
  return `Lyrics © ${year ? year + " " : ""}${owner}`;
}

function buildMetaLines(song, fonts, size, maxWidth) {
  const parts = [];
  const sw = song.songwriters.nodes[0]?.name;
  const gg = song.gaggles.nodes[0]?.name;
  const issues = song.issues.nodes.map((i) => i.name);
  const date = song.songDetails.dateWrittenOrUpdated;
  if (sw) parts.push(`By ${sw}`);
  if (gg) parts.push(`${gg} Gaggle`);
  if (issues.length) parts.push(issues.join(", "));
  if (date) {
    try {
      const formatted = new Date(date).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" });
      parts.push(formatted);
    } catch {}
  }
  // Pseudo-token list separated by middots; underline disabled for meta.
  const segs = [];
  for (let i = 0; i < parts.length; i++) {
    if (i > 0) segs.push({ text: "  ·  ", bold: false, italic: false, underline: false });
    segs.push({ text: parts[i], bold: false, italic: false, underline: false });
  }
  const wrap = (tokens) =>
    wrapTokens(tokens.map((s) => ({ kind: "text", ...s })), fonts, size, maxWidth)
      .filter((l) => l.kind === "line")
      .map((l) => l.segments);
  // Reuse wrapping logic by treating these as a single logical line.
  const lines = parts.length ? wrap(segs) : [];
  // Usage notice (D086): travels with every copied song sheet.
  const credit =
    `Free to sing and share with credit to the songwriter and the Raging Grannies. ` +
    `Not for sale. raginggrannies.org/songs/${song.slug}/`;
  lines.push(...wrap([{ text: credit, bold: false, italic: true, underline: false }]));
  return lines;
}

// --- Word songsheet (D095) ---------------------------------------------------
// A plain, editable .docx for gaggles that keep their song sheets in Word and
// need bigger type than the PDF: title, three header lines (Lyrics, Gaggle,
// Tune), then the lyrics at 18pt with bold, italics and underlines kept and
// one Word paragraph per sung line. No backgrounds, no tables, no styles to
// fight with. Written by hand (a .docx is a zip of XML) so the build needs no
// extra dependency; the fixed timestamp keeps the files byte-identical between
// builds.

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function zip(files) {
  const DOS_TIME = 0;
  const DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1; // 2026-01-01
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, data } of files) {
    const nameBuf = Buffer.from(name, "utf8");
    const raw = Buffer.from(data, "utf8");
    const comp = deflateRawSync(raw, { level: 9 });
    const crc = crc32(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(comp.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    locals.push(local, nameBuf, comp);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(DOS_TIME, 12);
    central.writeUInt16LE(DOS_DATE, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(comp.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + comp.length;
  }
  const centralBuf = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralBuf, end]);
}

function xmlEscape(s) {
  return s
    // Characters XML 1.0 does not allow would make Word refuse the file.
    .replace(/[^\x09\x0A\x0D\x20-퟿-�\u{10000}-\u{10FFFF}]/gu, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

const DOCX_FONT = "Arial";
// Sizes are in half-points, as Word stores them.
const DOCX_TITLE = 44; // 22pt
const DOCX_HEADER = 22; // 11pt
const DOCX_LYRICS = 36; // 18pt
const DOCX_NOTICE = 18; // 9pt

function docxRun(text, { size, bold, italic, underline, color } = {}) {
  if (!text) return "";
  const props =
    (bold ? "<w:b/>" : "") +
    (italic ? "<w:i/>" : "") +
    (underline ? '<w:u w:val="single"/>' : "") +
    (color ? `<w:color w:val="${color}"/>` : "") +
    (size ? `<w:sz w:val="${size}"/><w:szCs w:val="${size}"/>` : "");
  return `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ""}<w:t xml:space="preserve">${xmlEscape(text)}</w:t></w:r>`;
}

function docxPara(runs, { after = 0, size } = {}) {
  // The paragraph mark carries the size too, so an empty line between verses
  // is as tall as a sung line.
  const mark = size ? `<w:rPr><w:sz w:val="${size}"/><w:szCs w:val="${size}"/></w:rPr>` : "";
  return `<w:p><w:pPr><w:spacing w:before="0" w:after="${after}"/>${mark}</w:pPr>${runs}</w:p>`;
}

function generateDocx(song) {
  const title = decodeEntities(song.title);
  const sw = decodeEntities(song.songwriters.nodes[0]?.name || "");
  const gg = decodeEntities(song.gaggles.nodes[0]?.name || "");
  const tune = decodeEntities(song.tunes.nodes[0]?.name || "");

  const body = [];
  body.push(docxPara(docxRun(title, { size: DOCX_TITLE, bold: true }), { after: 120, size: DOCX_TITLE }));
  const header = [["Lyrics", sw], ["Gaggle", gg], ["Tune", tune]].filter(([, v]) => v);
  header.forEach(([label, value], i) => {
    body.push(
      docxPara(
        docxRun(`${label}: `, { size: DOCX_HEADER, bold: true }) + docxRun(value, { size: DOCX_HEADER }),
        { after: i === header.length - 1 ? 240 : 0, size: DOCX_HEADER },
      ),
    );
  });
  if (!header.length) body.push(docxPara("", { size: DOCX_HEADER }));

  // One paragraph per sung line. Each line is trimmed, so the stray spaces
  // the editor leaves after a line break don't indent it; any run of empty
  // lines becomes a single blank line between verses.
  // Most songs are a paragraph per verse with line breaks inside. About one
  // in ten is a paragraph per line with no line breaks at all (an empty
  // paragraph, if any, marks the verse). For those, a paragraph is one line.
  let html = song.songDetails.lyrics;
  if (!/<br\b/i.test(html)) html = html.replace(/<\/p\s*>/gi, "").replace(/<p\b[^>]*>/gi, "<br>");
  const lines = [[]];
  for (const t of htmlToTokens(html)) {
    if (t.kind === "br") lines.push([]);
    else lines[lines.length - 1].push({ ...t });
  }
  let lastBlank = true; // swallow blank lines before the first verse
  const lyricParas = [];
  for (const segs of lines) {
    while (segs.length && !segs[0].text.trim()) segs.shift();
    while (segs.length && !segs[segs.length - 1].text.trim()) segs.pop();
    if (!segs.length) {
      if (!lastBlank) lyricParas.push(docxPara("", { size: DOCX_LYRICS }));
      lastBlank = true;
      continue;
    }
    segs[0].text = segs[0].text.replace(/^\s+/, "");
    segs[segs.length - 1].text = segs[segs.length - 1].text.replace(/\s+$/, "");
    lyricParas.push(
      docxPara(
        segs.map((t) => docxRun(t.text, { size: DOCX_LYRICS, bold: t.bold, italic: t.italic, underline: t.underline })).join(""),
        { size: DOCX_LYRICS },
      ),
    );
    lastBlank = false;
  }
  if (lastBlank && lyricParas.length) lyricParas.pop();
  body.push(...lyricParas);

  // Copyright line (D087) and usage notice (D086) travel with the sheet.
  body.push(docxPara("", { size: DOCX_LYRICS }));
  body.push(docxPara(docxRun(copyrightLine(song), { size: DOCX_NOTICE }), { size: DOCX_NOTICE }));
  body.push(
    docxPara(
      docxRun(
        "Free to sing and share with credit to the songwriter and the Raging Grannies. " +
          `Not for sale. raginggrannies.org/songs/${song.slug}/`,
        { size: DOCX_NOTICE, italic: true },
      ),
      { size: DOCX_NOTICE },
    ),
  );

  const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
  const documentXml =
    `${head}<w:document ${W}><w:body>${body.join("")}` +
    '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/>' +
    '<w:pgMar w:top="1080" w:right="1080" w:bottom="1080" w:left="1080" w:header="720" w:footer="720" w:gutter="0"/>' +
    "</w:sectPr></w:body></w:document>";
  const stylesXml =
    `${head}<w:styles ${W}><w:docDefaults><w:rPrDefault><w:rPr>` +
    `<w:rFonts w:ascii="${DOCX_FONT}" w:hAnsi="${DOCX_FONT}" w:cs="${DOCX_FONT}" w:eastAsia="${DOCX_FONT}"/>` +
    `<w:sz w:val="${DOCX_LYRICS}"/><w:szCs w:val="${DOCX_LYRICS}"/><w:lang w:val="en-US"/>` +
    '</w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:before="0" w:after="0" w:line="264" w:lineRule="auto"/></w:pPr></w:pPrDefault>' +
    '</w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style></w:styles>';
  const coreXml =
    `${head}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" ` +
    'xmlns:dc="http://purl.org/dc/elements/1.1/">' +
    `<dc:title>${xmlEscape(title)}</dc:title><dc:creator>${xmlEscape(sw || gg || "Raging Grannies")}</dc:creator>` +
    "</cp:coreProperties>";

  return zip([
    {
      name: "[Content_Types].xml",
      data:
        `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
        '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>' +
        "</Types>",
    },
    {
      name: "_rels/.rels",
      data:
        `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
        '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>' +
        "</Relationships>",
    },
    { name: "word/document.xml", data: documentXml },
    {
      name: "word/_rels/document.xml.rels",
      data:
        `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
        "</Relationships>",
    },
    { name: "word/styles.xml", data: stylesXml },
    { name: "docProps/core.xml", data: coreXml },
  ]);
}

async function generatePdf(song, fonts) {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);

  // Already loaded fonts are passed in as { regular, bold, italic, boldItalic }.
  // PDFDocument.embedFont returns a font scoped to that document, so we re-embed
  // here per song.
  const embedded = {
    regular: await doc.embedFont(fonts.regularBytes, { subset: true }),
    bold: await doc.embedFont(fonts.boldBytes, { subset: true }),
    italic: await doc.embedFont(fonts.italicBytes, { subset: true }),
    boldItalic: await doc.embedFont(fonts.boldItalicBytes, { subset: true }),
  };

  let { page, y } = newPage(doc);
  const black = rgb(0, 0, 0);
  const gray = rgb(0.4, 0.4, 0.4);

  // Title (left-aligned, like a Word doc).
  const title = decodeEntities(song.title || "(untitled)");
  page.drawText(title, { x: CONTENT_X, y: y - TITLE_SIZE, size: TITLE_SIZE, font: embedded.bold, color: black });
  y -= TITLE_LH + 6;

  // Copyright line (Vicki, 2026-11-05): "Lyrics © <year> <owner>".
  const cr = copyrightLine(song);
  page.drawText(cr, { x: CONTENT_X, y: y - TUNE_SIZE, size: TUNE_SIZE, font: embedded.regular, color: black });
  y -= TUNE_LH;

  // Tune line (italic).
  const tune = song.tunes.nodes[0]?.name;
  if (tune) {
    const t = `Tune: ${decodeEntities(tune)}`;
    page.drawText(t, { x: CONTENT_X, y: y - TUNE_SIZE, size: TUNE_SIZE, font: embedded.italic, color: black });
    y -= TUNE_LH;
  }

  // Spacer before lyrics.
  y -= BODY_LH;

  // Lyrics.
  const tokens = htmlToTokens(song.songDetails.lyrics || "");
  const lines = wrapTokens(tokens, embedded, BODY_SIZE, CONTENT_W);

  for (const line of lines) {
    if (y - BODY_LH < CONTENT_BOTTOM) {
      ({ page, y } = newPage(doc));
    }
    if (line.kind === "blank") {
      y -= BODY_LH * 0.6;
      continue;
    }
    drawSegmentLine(page, line.segments, CONTENT_X, y - BODY_SIZE, BODY_SIZE, black);
    y -= BODY_LH;
  }

  // Metadata at bottom of last page (or new page if not enough room).
  const metaLines = buildMetaLines(song, embedded, META_SIZE, CONTENT_W);
  if (metaLines.length) {
    const metaHeight = metaLines.length * META_LH + 8;
    if (y - metaHeight < CONTENT_BOTTOM) {
      ({ page, y } = newPage(doc));
    }
    let metaY = CONTENT_BOTTOM + (metaLines.length - 1) * META_LH;
    for (const segs of metaLines) {
      drawSegmentLine(page, segs.map((s) => ({ ...s })), CONTENT_X, metaY, META_SIZE, gray);
      metaY -= META_LH;
    }
  }

  return await doc.save();
}

// --- main ------------------------------------------------------------------

(async () => {
  // Prefer the committed consolidated corpus — works where WPGraphQL isn't
  // reachable (CF Pages preview behind Imunify360 bot-protection). Fall back
  // to live WPGraphQL for local dev when the JSON is absent or empty.
  let songs = loadSongsFromJson();
  if (songs && songs.length > 0) {
    console.log(`[songsheets] loaded ${songs.length} songs from data/songs-consolidated.json`);
  } else if (GRAPHQL) {
    console.log("[songsheets] JSON corpus unavailable — fetching songs from WPGraphQL…");
    try {
      songs = await fetchAllSongs();
    } catch (err) {
      console.warn(`[songsheets] fetch failed: ${err.message}`);
      console.warn(
        "[songsheets] skipping songsheet generation (build continues; songsheet PDFs will be missing or stale)",
      );
      process.exit(0);
    }
    console.log(`[songsheets] got ${songs.length} songs`);
  } else {
    console.warn(
      "[songsheets] no JSON corpus and no PUBLIC_WP_GRAPHQL_ENDPOINT — skipping (build continues; songsheet PDFs will be missing or stale)",
    );
    process.exit(0);
  }

  console.log("[songsheets] loading fonts…");
  const fontBytes = {
    regularBytes: readFileSync(resolve(FONT_DIR, "CrimsonText-Regular.ttf")),
    boldBytes: readFileSync(resolve(FONT_DIR, "CrimsonText-Bold.ttf")),
    italicBytes: readFileSync(resolve(FONT_DIR, "CrimsonText-Italic.ttf")),
    boldItalicBytes: readFileSync(resolve(FONT_DIR, "CrimsonText-BoldItalic.ttf")),
  };

  mkdirSync(OUT_DIR, { recursive: true });

  const start = Date.now();
  let generated = 0;
  let skipped = 0;
  let failed = 0;

  for (const song of songs) {
    const lyrics = song.songDetails?.lyrics;
    if (!lyrics || !lyrics.replace(/<[^>]*>/g, "").trim()) {
      skipped++;
      continue;
    }
    try {
      const bytes = await generatePdf(song, fontBytes);
      writeFileSync(resolve(OUT_DIR, `${song.slug}.pdf`), bytes);
      writeFileSync(resolve(OUT_DIR, `${song.slug}.docx`), generateDocx(song));
      generated++;
    } catch (e) {
      failed++;
      console.warn(`[songsheets] FAIL ${song.slug}: ${(e instanceof Error ? e.message : e)}`);
    }
    if ((generated + skipped + failed) % 100 === 0) {
      console.log(`[songsheets] ${generated + skipped + failed}/${songs.length}…`);
    }
  }

  const secs = ((Date.now() - start) / 1000).toFixed(1);
  console.log(`[songsheets] done in ${secs}s — generated ${generated}, skipped ${skipped} (no lyrics), failed ${failed}`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
