// What each tab shows. Every function returns HTML; main.ts wires the clicks
// through data-act attributes.

import { GAGGLE_STATUS, MEMORIAL_STATUS, NOMINATION_STATUS, SESSION_KIND, SESSION_STATUS, VOLUNTEER_STATUS } from "./forms";
import {
  type Row, D, S, bothZones, clock, UNCON_DAY, ago, byId, committee, daysUntil, dueText, esc, fmtDate, person, personName,
  richText, sortTasks, sortedCommittees, sortedPeople, sourceText, today,
} from "./core";

export const TABS: [string, string][] = [
  ["home", "Home"], ["committees", "Subcommittees"], ["meetings", "Meetings"],
  ["schedule", "Schedule"], ["trackers", "Trackers"], ["past", "Past UnCons"], ["people", "People"],
  ["links", "Links"],
];

const preset = (p: Row) => esc(JSON.stringify(p));
const addBtn = (form: string, label: string, p: Row = {}, solid = true) =>
  `<button type="button" class="hub-btn${solid ? " solid" : ""}" data-act="add" data-form="${form}" data-preset="${preset(p)}">${label}</button>`;
const changeBtn = (table: string, id: number, label = "Change") =>
  `<button type="button" class="hub-linkbtn" data-act="edit" data-table="${table}" data-id="${id}">${label}</button>`;
const details = (key: string, summary: string, body: string) =>
  `<details class="hub-details" data-key="${key}"${S.open.has(key) ? " open" : ""}><summary>${summary}</summary>${body}</details>`;

const zoomBtn = (m: Row) =>
  m.zoom ? `<a class="hub-btn solid" href="${esc(m.zoom)}" target="_blank" rel="noopener" style="text-decoration:none">Join on Zoom</a>` : "";

function taskRow(t: Row, show: { owner?: boolean; committee?: boolean }): string {
  const meta = [
    show.owner ? esc(personName(t.owner_id)) : "",
    show.committee ? esc(committee(t.committee_id)?.name ?? "General") : "",
    dueText(t),
    esc(sourceText(t)),
  ].filter(Boolean);
  return `<li class="hub-task${t.done ? " done" : ""}">
    <input type="checkbox" data-act="toggle" data-id="${t.id}"${t.done ? " checked" : ""} aria-label="Done: ${esc(t.title)}">
    <div><button type="button" class="hub-task-title" data-act="edit" data-table="tasks" data-id="${t.id}">${esc(t.title)}</button></div>
    ${meta.length ? `<div class="hub-task-meta">${meta.map((m) => `<span>${m}</span>`).join("")}</div>` : ""}
  </li>`;
}

/** Open to-dos as a list, finished ones folded away underneath. */
function taskBlock(key: string, list: Row[], show: { owner?: boolean; committee?: boolean }, empty: string): string {
  const sorted = sortTasks(list);
  const open = sorted.filter((t) => !t.done);
  const done = sorted.filter((t) => t.done);
  return (open.length ? `<ul class="hub-tasks">${open.map((t) => taskRow(t, show)).join("")}</ul>` : `<p class="hub-empty">${empty}</p>`) +
    (done.length ? details(`done-${key}`, `Done (${done.length})`, `<ul class="hub-tasks">${done.map((t) => taskRow(t, show)).join("")}</ul>`) : "");
}

// ---------------------------------------------------------------- Home

function home(): string {
  const d = D();
  const days = daysUntil(UNCON_DAY);
  const next = [...d.meetings].filter((m) => m.date >= today()).sort((a, b) => a.date.localeCompare(b.date))[0];
  const mine = d.tasks.filter((t) => t.owner_id === S.me);
  const soon = sortTasks(d.tasks.filter((t) => !t.done && t.owner_id !== S.me && t.due && daysUntil(t.due) <= 14));
  const nobody = d.tasks.filter((t) => !t.done && !t.owner_id);

  const countdown = days > 0
    ? `<div class="hub-big">${days}</div><p class="hub-sub">${days === 1 ? "day" : "days"} until the UnCon opens on ${fmtDate(UNCON_DAY, true)}.</p>`
    : `<div class="hub-big">It's on!</div><p class="hub-sub">The UnCon opened ${fmtDate(UNCON_DAY, true)}.</p>`;

  const meeting = next
    ? `<h2>Next meeting</h2>
       <p class="hub-sub"><strong>${fmtDate(next.date, true)}</strong>${next.time ? `, ${esc(next.time)}` : ""}${
         daysUntil(next.date) === 0 ? " (today)" : daysUntil(next.date) === 1 ? " (tomorrow)" : ""}</p>
       ${next.agenda ? `<h3>Agenda</h3>${richText(next.agenda, "meetings", next.id, "agenda")}` : `<p class="hub-empty">No agenda yet.</p>`}
       <div class="hub-row-actions">${zoomBtn(next)}${changeBtn("meetings", next.id, "Add to the agenda")}</div>`
    : `<h2>Next meeting</h2><p class="hub-empty">No meeting on the calendar.</p><div class="hub-row-actions">${addBtn("meetings", "Add a meeting", {}, false)}</div>`;

  return `<div class="hub-grid two">
    <div class="hub-grid">
      <section class="hub-card tint">${countdown}</section>
      <section class="hub-card">${meeting}</section>
    </div>
    <div class="hub-grid">
      <section class="hub-card">
        <h2>My to-dos</h2>
        ${taskBlock("mine", mine, { committee: true }, "Nothing on your plate. Enjoy it while it lasts.")}
        <div class="hub-row-actions">${addBtn("tasks", "Add a to-do", { owner_id: S.me })}</div>
      </section>
      ${soon.length ? `<section class="hub-card"><h2>Coming due for others</h2>
        <p class="hub-sub">Due in the next two weeks, or overdue.</p>
        <ul class="hub-tasks">${soon.map((t) => taskRow(t, { owner: true, committee: true })).join("")}</ul></section>` : ""}
      ${nobody.length ? `<section class="hub-card"><h2>Looking for a volunteer</h2>
        <p class="hub-sub">Nobody has these yet. Open one and put your name on it.</p>
        <ul class="hub-tasks">${sortTasks(nobody).map((t) => taskRow(t, { committee: true })).join("")}</ul></section>` : ""}
    </div>
  </div>
  <section class="hub-card" style="margin-top:22px">
    <h2>Lately</h2>
    ${d.log.length ? `<ul class="hub-log">${d.log.slice(0, 14).map((l) =>
      `<li><strong>${esc(l.actor)}</strong> ${esc(l.action)} ${esc(l.summary)} <span>(${ago(l.ts)})</span></li>`).join("")}</ul>`
      : `<p class="hub-empty">Nothing yet.</p>`}
  </section>`;
}

/** A tracker list that starts closed; the page remembers which ones are open. */
const acc = (key: string, title: string, n: number, body: string) =>
  `<details class="hub-card hub-acc" data-key="trk-${key}"${S.open.has(`trk-${key}`) ? " open" : ""}>
    <summary><h2>${title}</h2><span class="hub-acc-n">${n}</span></summary>${body}</details>`;

// ---------------------------------------------------------------- Subcommittees

function committeeTile(c: Row | null): string {
  const d = D();
  const tasks = d.tasks.filter((t) => (c ? t.committee_id === c.id : !committee(t.committee_id)) && !t.done);
  const late = tasks.filter((t) => t.due && daysUntil(t.due) < 0).length;
  const members = c ? (c.members as number[]).map(person).filter(Boolean) as Row[] : [];
  const next = sortTasks(tasks).find((t) => t.due);
  return `<section class="hub-card${c ? "" : " tint"}"><a class="hub-open" href="#committees/${c ? c.id : "general"}">
    <h2>${esc(c ? c.name : "General")}</h2>
    <p class="hub-sub">${esc(c ? c.blurb : "To-dos for the whole committee, and ones tagged in meeting notes.")}</p>
    ${c?.email ? `<p class="hub-item-meta" style="margin:0 0 10px"><strong>${esc(c.email)}</strong></p>` : ""}
    ${c ? `<div class="hub-people">${members.length
      ? members.map((p) => `<span class="hub-pill">${esc(p.name)}</span>`).join("")
      : `<span class="hub-empty">${/whole committee/i.test(c.blurb) ? "Everyone" : "Nobody on it yet."}</span>`}</div>` : ""}
    <div class="hub-item-meta" style="margin-top:10px">
      <span><strong>${tasks.length}</strong> open ${tasks.length === 1 ? "to-do" : "to-dos"}</span>
      ${late ? `<span class="hub-late">${late} overdue</span>` : ""}
      ${next ? `<span>next due ${fmtDate(next.due)}</span>` : ""}
    </div>
    <div class="hub-row-actions"><span class="hub-btn solid">Open this page</span></div>
  </a></section>`;
}

/** One subcommittee's own page: everything that belongs to it, in one place. */
function committeePage(c: Row | null): string {
  const d = D();
  const mine = (r: Row) => (c ? r.committee_id === c.id : !committee(r.committee_id));
  const members = c ? (c.members as number[]).map(person).filter(Boolean) as Row[] : [];
  const tasks = d.tasks.filter(mine);
  const lessons = c ? d.lessons.filter(mine) : [];
  const decided = c ? [...d.decisions].filter(mine).sort((a, b) => (b.date || "").localeCompare(a.date || "")) : [];
  const asks = c ? d.questions.filter((q) => mine(q) && q.status !== "settled") : [];
  const sess = c ? [...d.sessions].filter(mine).sort((a, b) => a.day.localeCompare(b.day) || a.start.localeCompare(b.start)) : [];
  const back = `<a class="hub-back" href="#committees">&larr; All subcommittees</a>`;
  if (!c) {
    return `${back}<section class="hub-card tint">
      <h2>General</h2>
      <p class="hub-sub">To-dos for the whole committee, and ones tagged in meeting notes.</p>
      ${taskBlock("general", tasks, { owner: true }, "No general to-dos.")}
      <div class="hub-row-actions">${addBtn("tasks", "Add a to-do")}</div>
    </section>`;
  }
  return `${back}
  <section class="hub-card tint" style="margin-bottom:22px">
    <h2 style="font-size:36px">${esc(c.name)}</h2>
    ${c.blurb ? `<p class="hub-sub">${esc(c.blurb)}</p>` : ""}
    ${c.email ? `<p class="hub-item-meta" style="margin:0 0 10px">Gaggles write to <a class="hub-a" href="mailto:${esc(c.email)}">${esc(c.email)}</a></p>` : ""}
    <div class="hub-people">${members.length
      ? members.map((p) => `<span class="hub-pill">${esc(p.name)}</span>`).join("")
      : `<span class="hub-empty">${/whole committee/i.test(c.blurb) ? "Everyone" : "Nobody on it yet."}</span>`}</div>
    <div class="hub-row-actions"><button type="button" class="hub-btn" data-act="edit" data-table="committees" data-id="${c.id}">Change who's on it</button></div>
  </section>
  <div class="hub-grid two">
    <div class="hub-grid">
      <section class="hub-card">
        <h2>To-dos</h2>
        ${taskBlock(`c${c.id}`, tasks, { owner: true }, "No to-dos yet.")}
        <div class="hub-row-actions">${addBtn("tasks", "Add a to-do", { committee_id: c.id })}</div>
      </section>
      <section class="hub-card">
        <h2>Still to settle</h2>
        ${asks.length ? `<ul class="hub-list">${asks.map((q) => `<li class="hub-item">${richText(q.text, "questions", q.id, "text")}
          <div class="hub-item-meta"><span>${q.kind === "parking" ? "Parking lot" : "Open question"}</span>${changeBtn("questions", q.id)}</div></li>`).join("")}</ul>`
          : `<p class="hub-empty">Nothing hanging for this subcommittee.</p>`}
        <div class="hub-row-actions">${addBtn("questions", "Add a question", { kind: "open", committee_id: c.id }, false)}</div>
      </section>
      <section class="hub-card">
        <h2>What we've decided</h2>
        ${decided.length ? `<ul class="hub-list">${decided.map(decisionItem).join("")}</ul>` : `<p class="hub-empty">No decisions for this subcommittee yet.</p>`}
        <div class="hub-row-actions">${addBtn("decisions", "Record a decision", { committee_id: c.id }, false)}</div>
      </section>
    </div>
    <div class="hub-grid">
      <section class="hub-card">
        <h2>Notes</h2>
        ${c.notes ? richText(c.notes, "committees", c.id, "notes") : `<p class="hub-empty">No notes yet.</p>`}
        <div class="hub-row-actions"><button type="button" class="hub-btn" data-act="notes" data-id="${c.id}">${c.notes ? "Edit notes" : "Write notes"}</button></div>
      </section>
      <section class="hub-card">
        <h2>On the schedule</h2>
        ${sess.length ? sess.map((x) => `<div class="hub-sess ${x.status}"><div class="hub-sess-time">${fmtDate(x.day)}<small>${x.start ? bothZones(x.start) : "Time not set"}</small></div>
          <div><div class="hub-sess-title">${esc(x.title)}</div><div class="hub-item-meta"><span>${esc(SESSION_STATUS[x.status] ?? x.status)}</span>${changeBtn("sessions", x.id)}</div></div></div>`).join("")
          : `<p class="hub-empty">Nothing of ours on the schedule yet.</p>`}
        <div class="hub-row-actions">${addBtn("sessions", "Add a session", { committee_id: c.id }, false)}</div>
      </section>
      ${lessons.length ? `<section class="hub-card">
        <h2>Lessons from past UnCons</h2>
        <ul class="hub-list">${lessons.map(lessonItem).join("")}</ul>
      </section>` : ""}
    </div>
  </div>`;
}

function committees(): string {
  if (S.sub === "general") return committeePage(null);
  if (S.sub) {
    const c = committee(Number(S.sub));
    if (c) return committeePage(c);
  }
  return `<div class="hub-grid two">
    ${sortedCommittees().map(committeeTile).join("")}
    ${committeeTile(null)}
  </div>
  <div class="hub-row-actions">${addBtn("committees", "Add a subcommittee", { sort: D().committees.length }, false)}</div>`;
}

// ---------------------------------------------------------------- Meetings

function meetingCard(m: Row, tint = false): string {
  return `<section class="hub-card${tint ? " tint" : ""}">
    <h2>${fmtDate(m.date, true)}</h2>
    <p class="hub-sub">${[m.title, m.time].filter(Boolean).map(esc).join(", ")}</p>
    <h3>Agenda</h3>
    ${m.agenda ? richText(m.agenda, "meetings", m.id, "agenda") : `<p class="hub-empty">No agenda yet.</p>`}
    <h3>Notes</h3>
    ${m.notes ? richText(m.notes, "meetings", m.id, "notes") : `<p class="hub-empty">No notes yet.</p>`}
    <div class="hub-row-actions">
      ${m.date >= today() ? zoomBtn(m) : ""}
      <button type="button" class="hub-btn" data-act="edit" data-table="meetings" data-id="${m.id}">Edit agenda and notes</button>
      ${addBtn("decisions", "Record a decision", { meeting_id: m.id, date: m.date }, false)}
    </div>
  </section>`;
}

function decisionItem(x: Row): string {
  const meta = [x.date ? fmtDate(x.date) : "", committee(x.committee_id)?.name ?? ""].filter(Boolean).map(esc);
  return `<li class="hub-item">${richText(x.text, "decisions", x.id, "text")}
    <div class="hub-item-meta">${meta.map((m) => `<span>${m}</span>`).join("")}${changeBtn("decisions", x.id)}</div></li>`;
}

function questionList(kind: string, key: string, empty: string): string {
  const rows = D().questions.filter((q) => q.kind === kind);
  const item = (q: Row) => `<li class="hub-item">${richText(q.text, "questions", q.id, "text")}
    ${q.answer ? `<p class="hub-text" style="margin-top:4px"><strong>Settled:</strong> ${esc(q.answer)}</p>` : ""}
    <div class="hub-item-meta">${committee(q.committee_id) ? `<span>${esc(committee(q.committee_id)!.name)}</span>` : ""}${changeBtn("questions", q.id)}</div></li>`;
  const open = rows.filter((q) => q.status !== "settled");
  const done = rows.filter((q) => q.status === "settled");
  return (open.length ? `<ul class="hub-list">${open.map(item).join("")}</ul>` : `<p class="hub-empty">${empty}</p>`) +
    (done.length ? details(`q-${key}`, `${kind === "open" ? "Settled" : "Taken up"} (${done.length})`, `<ul class="hub-list">${done.map(item).join("")}</ul>`) : "");
}

function meetings(): string {
  const all = [...D().meetings];
  const coming = all.filter((m) => m.date >= today()).sort((a, b) => a.date.localeCompare(b.date));
  const past = all.filter((m) => m.date < today()).sort((a, b) => b.date.localeCompare(a.date));
  const decided = [...D().decisions].sort((a, b) => (b.date || "").localeCompare(a.date || "") || b.id - a.id);
  return `<div class="hub-row-actions" style="margin:0 0 20px">${addBtn("meetings", "Add a meeting")}${addBtn("decisions", "Record a decision", {}, false)}</div>
  <div class="hub-grid two">
    <div class="hub-grid">
      ${coming.length ? coming.map((m, i) => meetingCard(m, i === 0)).join("") : `<section class="hub-card"><h2>Coming up</h2><p class="hub-empty">No meeting on the calendar.</p></section>`}
      ${past.length ? `<section class="hub-card"><h2>Earlier meetings</h2>${past.map((m) =>
        details(`m-${m.id}`, `${fmtDate(m.date, true)}${m.title ? `: ${esc(m.title)}` : ""}`, meetingCard(m))).join("")}</section>` : ""}
    </div>
    <section class="hub-card">
      <h2>What we've decided</h2>
      <p class="hub-sub">So nobody has to argue it twice.</p>
      ${decided.length ? `<ul class="hub-list">${decided.map(decisionItem).join("")}</ul>` : `<p class="hub-empty">No decisions written down yet.</p>`}
    </section>
  </div>
  <div class="hub-grid two" style="margin-top:22px">
    <section class="hub-card">
      <h2>Still to settle</h2>
      <p class="hub-sub">Questions we've raised and not yet answered.</p>
      ${questionList("open", "open", "Nothing hanging. Imagine that.")}
      <div class="hub-row-actions">${addBtn("questions", "Add a question", { kind: "open" }, false)}</div>
    </section>
    <section class="hub-card">
      <h2>Parking lot</h2>
      <p class="hub-sub">Good ideas that aren't anyone's job yet.</p>
      ${questionList("parking", "parking", "The lot is empty.")}
      <div class="hub-row-actions">${addBtn("questions", "Park an idea", { kind: "parking" }, false)}</div>
    </section>
  </div>`;
}

// ---------------------------------------------------------------- Schedule

const mins = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));
const lengthText = (n: number) => (n < 60 ? `${n} min` : `${Math.floor(n / 60)} hr${n % 60 ? ` ${n % 60} min` : ""}`);

function sessionRow(x: Row, day: Row[]): string {
  // Two things in the same Zoom room at the same time is a mistake; in different rooms it is a choice.
  const clash = x.start && x.minutes ? day.filter((o) => o.id !== x.id && o.start && o.minutes &&
    o.room.trim().toLowerCase() === x.room.trim().toLowerCase() &&
    mins(o.start) < mins(x.start) + x.minutes && mins(x.start) < mins(o.start) + o.minutes) : [];
  const beside = x.start && x.minutes ? day.filter((o) => o.id !== x.id && o.start && o.minutes && !clash.includes(o) &&
    mins(o.start) < mins(x.start) + x.minutes && mins(x.start) < mins(o.start) + o.minutes) : [];
  const meta = [
    `<span class="hub-tag">${esc(SESSION_KIND[x.kind] ?? x.kind)}</span>`,
    `<span class="hub-tag${x.status === "confirmed" ? " firm" : x.status === "idea" ? " zoom" : ""}">${esc(SESSION_STATUS[x.status] ?? x.status)}</span>`,
    x.host ? `<span>Led by ${esc(x.host)}</span>` : `<span>Nobody leading yet</span>`,
    x.room ? `<span>${esc(x.room)}</span>` : "",
    committee(x.committee_id) ? `<span>${esc(committee(x.committee_id)!.name)}</span>` : "",
    beside.length ? `<span>At the same time as ${beside.map((o) => esc(o.title)).join(", ")}</span>` : "",
    clash.length ? `<span class="hub-late">Same room and time as ${clash.map((o) => esc(o.title)).join(", ")}</span>` : "",
  ].filter(Boolean);
  return `<div class="hub-sess ${x.status}">
    <div class="hub-sess-time">${x.start ? `${clock(x.start)} Pacific<small>${clock(x.start, 3)} Eastern${x.minutes ? `, ${lengthText(x.minutes)}` : ""}</small>` : `Time not set${x.minutes ? `<small>${lengthText(x.minutes)}</small>` : ""}`}</div>
    <div>
      <div class="hub-sess-title">${esc(x.title)}</div>
      <div class="hub-item-meta">${meta.join("")}${changeBtn("sessions", x.id)}</div>
      ${x.notes ? richText(x.notes, "sessions", x.id, "notes") : ""}
    </div>
  </div>`;
}

function schedule(): string {
  const all = [...D().sessions].sort((a, b) => a.day.localeCompare(b.day) || (a.start || "99").localeCompare(b.start || "99") || a.id - b.id);
  // Always show the first three days; later ones appear once something is on them.
  const days = [...new Set([0, 1, 2].map((n) => {
    const d = new Date(`${UNCON_DAY}T12:00:00`);
    d.setDate(d.getDate() + n);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }).concat(all.map((x) => x.day)))].sort();
  const firm = all.filter((x) => x.status === "confirmed").length;
  return `<section class="hub-card tint" style="margin-bottom:22px">
    <h2>The shape of the days</h2>
    <p class="hub-sub">Roughly three things a day: a workshop, something social, and show and tell. Times are typed in Pacific; Eastern is shown beside them.</p>
    <div class="hub-item-meta"><span><strong>${all.length}</strong> ${all.length === 1 ? "session" : "sessions"} on the board</span><span><strong>${firm}</strong> confirmed</span><span><strong>${
      all.filter((x) => !x.host).length}</strong> with nobody leading yet</span></div>
    <div class="hub-row-actions">${addBtn("sessions", "Add a session")}</div>
  </section>
  <div class="hub-grid">${days.map((day) => {
    const list = all.filter((x) => x.day === day);
    const n = Math.round((new Date(`${day}T12:00:00`).getTime() - new Date(`${UNCON_DAY}T12:00:00`).getTime()) / 86400000) + 1;
    return `<section class="hub-card">
      <h2>${fmtDate(day, true)}</h2>
      <p class="hub-sub">${n >= 1 ? `Day ${n}` : "Before the UnCon"}${list.length ? `, ${lengthText(list.reduce((t, x) => t + (x.minutes || 0), 0))} in all` : ""}</p>
      ${list.length ? list.map((x) => sessionRow(x, list)).join("") : `<p class="hub-empty">Nothing on this day yet.</p>`}
      <div class="hub-row-actions">${addBtn("sessions", "Add to this day", { day }, false)}</div>
    </section>`;
  }).join("")}</div>`;
}

// ---------------------------------------------------------------- Trackers

const VIDEO_KIND: Record<string, string> = { show_and_tell: "Show and Tell", memorial: "Memorial", speaker: "Speaker", workshop: "Workshop" };
const VIDEO_STATUS: Record<string, string> = {
  received: "Arrived", processed: "Being readied", archived: "Saved, waiting for YouTube",
  uploaded: "On YouTube (private until checked)", flagged: "Needs a look from the Web Granny", failed: "Hit a snag",
};
const tally = (rows: Row[], labels: Record<string, string>) =>
  Object.entries(labels).map(([k, label]) => [rows.filter((r) => r.status === k).length, label] as const)
    .filter(([n]) => n).map(([n, label]) => `<span><strong>${n}</strong> ${esc(label.toLowerCase())}</span>`).join("");
const table = (head: string[], rows: string[]) =>
  `<div style="overflow-x:auto"><table class="hub-table"><thead><tr>${head.map((h) => `<th>${h}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody></table></div>`;
const sameGaggle = (a: string, b: string) => {
  const n = (x: string) => x.toLowerCase().replace(/raging grannies|grannies|gaggle/g, "").replace(/[^a-z0-9]/g, "");
  return !!n(a) && n(a) === n(b);
};

/** "62 words", with the guide beside it once a tribute runs well past it. */
const wordCount = (text: string) => {
  const n = text.trim().split(/\s+/).filter(Boolean).length;
  return `${n} ${n === 1 ? "word" : "words"}${n > 60 ? "; the guide is about 50" : ""}`;
};
const photoNote = (m: Row) => {
  const n = (m.has_photo ? 1 : 0) + (m.photo2 ? 1 : 0);
  const count = n ? `${n} ${n === 1 ? "photo" : "photos"}` : "";
  return count + (m.photo_small ? `${count ? "<br>" : ""}<span class="hub-late">Too small, asked again</span>` : "");
};

/** The keynote list as a plain page to read or print: who can be invited first, then who cannot. */
export function nominationSheet(): string {
  const all = [...D().nominations].sort((a, b) => a.nominee.localeCompare(b.nominee));
  const item = (n: Row, withNotes: boolean) => `<article><h2>${esc(n.nominee)}</h2>
    <p class="from">${n.gaggle ? `Nominated by: ${esc(n.gaggle)}` : "Nominating gaggle not yet known"}</p>
    <p>${n.bio ? esc(n.bio).replace(/\n/g, "<br>") : "<em>No bio yet.</em>"}</p>${
      withNotes && n.notes ? `<p class="from">${esc(n.notes).replace(/\n/g, "<br>")}</p>` : ""}</article>`;
  const yes = all.filter((n) => n.status !== "not_eligible");
  const no = all.filter((n) => n.status === "not_eligible");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex">
  <title>Keynote nominations, UnCon 2027</title><style>
    body { font: 17px/1.5 Georgia, serif; color: #1c1326; max-width: 720px; margin: 32px auto; padding: 0 20px; }
    h1 { font-size: 30px; margin: 0 0 4px; } h2 { font-size: 20px; margin: 0; } h3 { font-size: 22px; margin: 36px 0 8px; border-bottom: 2px solid #1c1326; }
    article { padding: 14px 0; border-bottom: 1px solid #bbb; break-inside: avoid; } p { margin: 6px 0 0; }
    .from, .sub { color: #555; font-size: 15px; } button { font: inherit; padding: 8px 18px; margin: 14px 0; cursor: pointer; }
    @media print { button { display: none; } body { margin: 0 auto; } }
  </style></head><body>
  <h1>Keynote nominations</h1>
  <p class="sub">Raging Grannies UnConvention 2027. For the planning committee only. ${yes.length} ${yes.length === 1 ? "name" : "names"} to consider.</p>
  <button type="button" onclick="window.print()">Print this list</button>
  ${yes.map((n) => item(n, false)).join("")}
  ${no.length ? `<h3>Not eligible</h3>${no.map((n) => item(n, true)).join("")}` : ""}
  </body></html>`;
}

function trackers(): string {
  const d = D();
  const noms = [...d.nominations].sort((a, b) => a.nominee.localeCompare(b.nominee));
  const mem = [...d.memorial].sort((a, b) => a.gaggle.localeCompare(b.gaggle) || a.name.localeCompare(b.name));
  const vids = [...d.videos].sort((a, b) => b.received.localeCompare(a.received));
  const vols = [...d.volunteers].sort((a, b) => a.name.localeCompare(b.name));
  const all = [...d.gaggles].sort((a, b) => a.name.localeCompare(b.name));
  const f = S.gaggleFilter;
  const shown = all.filter((g) => f === "all" || g.status === f);
  const hasVideo = (g: Row) => vids.some((v) => sameGaggle(v.gaggle, g.name));
  const filter = (key: string, label: string, n: number) =>
    `<button type="button" class="hub-tab" data-act="gfilter" data-filter="${key}"${f === key ? ' aria-current="page"' : ""}>${label} (${n})</button>`;

  return `<div class="hub-grid">
  ${acc("nominations", "Keynote nominations", noms.length, `
    <p class="hub-sub">Nominations close December 31, 2026. We rank them together in January.</p>
    ${noms.length ? `<div class="hub-item-meta" style="margin-bottom:10px">${tally(noms, NOMINATION_STATUS)}</div>` + table(["Nominee", "From", "Where it stands", ""], noms.map((n) => `<tr>
      <td><strong>${esc(n.nominee)}</strong>${n.bio ? details(`nom-${n.id}`, "Read the bio", `<p class="hub-text">${esc(n.bio)}</p>`) : ""}${
        n.notes ? richText(n.notes, "nominations", n.id, "notes") : ""}</td>
      <td>${esc(n.gaggle)}</td><td>${esc(NOMINATION_STATUS[n.status] ?? n.status)}</td><td>${changeBtn("nominations", n.id)}</td></tr>`))
      : `<p class="hub-empty">No nominations entered yet.</p>`}
    <div class="hub-row-actions">${addBtn("nominations", "Add a nomination")}${
      noms.length ? `<button type="button" class="hub-btn" data-act="print-noms">Read or print the whole list</button>` : ""}</div>`)}

  ${acc("videos", "Show and Tell videos", vids.length, `
    <p class="hub-sub">This list fills itself in as gaggles send videos through the upload page.</p>
    ${vids.length ? `<div class="hub-item-meta" style="margin-bottom:10px"><span><strong>${vids.length}</strong> ${vids.length === 1 ? "video" : "videos"} from <strong>${
        new Set(vids.map((v) => v.gaggle.toLowerCase())).size}</strong> ${new Set(vids.map((v) => v.gaggle.toLowerCase())).size === 1 ? "gaggle" : "gaggles"}</span></div>` +
      table(["Gaggle", "Title", "Kind", "Length", "Where it stands", "Arrived"], vids.map((v) => `<tr>
        <td><strong>${esc(v.gaggle)}</strong></td><td>${esc(v.title)}</td><td>${esc(VIDEO_KIND[v.kind] ?? v.kind)}</td><td>${esc(v.duration)}</td>
        <td>${esc(VIDEO_STATUS[v.status] ?? v.status)}</td><td>${esc(v.received.slice(0, 10))}</td></tr>`))
      : `<p class="hub-empty">No videos yet.</p>`}`)}

  ${acc("memorial", "Memorial", mem.length, `
    <p class="hub-sub">The grannies we will remember, and what we have for each.</p>
    ${mem.length ? `<div class="hub-item-meta" style="margin-bottom:10px">${tally(mem, MEMORIAL_STATUS)}</div>` + table(["Name", "Gaggle", "Dates", "Photo", "Where it stands", ""], mem.map((m) => `<tr>
      <td><strong>${esc(m.name)}</strong>${m.tribute ? details(`mem-${m.id}`, `Read the tribute (${wordCount(m.tribute)})`, `<p class="hub-text">${esc(m.tribute)}</p>`) : ""}${
        m.notes ? richText(m.notes, "memorial", m.id, "notes") : ""}</td>
      <td>${esc(m.gaggle)}</td><td>${esc(m.dates)}</td><td>${photoNote(m)}</td>
      <td>${esc(MEMORIAL_STATUS[m.status] ?? m.status)}</td><td>${changeBtn("memorial", m.id)}</td></tr>`))
      : `<p class="hub-empty">No names entered yet.</p>`}
    <div class="hub-row-actions">${addBtn("memorial", "Add a name")}</div>`)}

  ${acc("volunteers", "Grannies who offered to help", vols.length, `
    <p class="hub-sub">Potential volunteers, and where each conversation stands.</p>
    ${vols.length ? `<div class="hub-item-meta" style="margin-bottom:10px">${tally(vols, VOLUNTEER_STATUS)}</div>` + table(["Name", "Gaggle", "Offered to", "Where it stands", ""], vols.map((v) => `<tr>
      <td><strong>${esc(v.name)}</strong>${v.email ? `<br><a class="hub-a" href="mailto:${esc(v.email)}">${esc(v.email)}</a>` : ""}</td>
      <td>${esc(v.gaggle)}</td><td><p class="hub-text">${esc(v.offered)}</p>${v.notes ? richText(v.notes, "volunteers", v.id, "notes") : ""}</td>
      <td>${esc(VOLUNTEER_STATUS[v.status] ?? v.status)}</td><td>${changeBtn("volunteers", v.id)}</td></tr>`))
      : `<p class="hub-empty">No volunteers listed yet.</p>`}
    <div class="hub-row-actions">${addBtn("volunteers", "Add a volunteer")}</div>`)}

  ${acc("gaggles", "Gaggles", all.length, `
    <p class="hub-sub">Who we've reached and who's coming.</p>
    <div class="hub-filter">${filter("all", "All", all.length)}${Object.entries(GAGGLE_STATUS).map(([k, label]) => {
      const n = all.filter((g) => g.status === k).length;
      return n ? filter(k, label, n) : "";
    }).join("")}</div>
    ${shown.length ? table(["Gaggle", "Where it stands", "Note", "Video", ""], shown.map((g) => `<tr>
      <td><strong>${esc(g.name)}</strong></td><td>${esc(GAGGLE_STATUS[g.status] ?? g.status)}</td><td>${esc(g.note)}</td>
      <td>${hasVideo(g) ? "Sent" : ""}</td><td>${changeBtn("gaggles", g.id)}</td></tr>`))
      : `<p class="hub-empty">No gaggles listed.</p>`}
    <div class="hub-row-actions">${addBtn("gaggles", "Add a gaggle", {}, false)}</div>`)}
  </div>`;
}

// ---------------------------------------------------------------- Past UnCons

const APPLIES: Record<string, [string, string]> = {
  both: ["", ""],
  zoom: ["zoom", "Good for Zoom"],
  in_person: ["", "In person only"],
};

function lessonItem(l: Row): string {
  const doc = byId("documents", l.document_id);
  const [cls, label] = APPLIES[l.applies] ?? APPLIES.both;
  const meta = [
    label ? `<span class="hub-tag ${cls}">${label}</span>` : "",
    committee(l.committee_id) ? `<span>For ${esc(committee(l.committee_id)!.name)}</span>` : "",
    doc ? (doc.url ? `<a class="hub-a" href="${esc(doc.url)}" target="_blank" rel="noopener">${esc(doc.title)}</a>` : `<span>${esc(doc.title)}</span>`) : "",
  ].filter(Boolean);
  return `<li class="hub-item">${richText(l.text, "lessons", l.id, "text")}
    <div class="hub-item-meta">${meta.join("")}${changeBtn("lessons", l.id)}</div></li>`;
}

function past(): string {
  const d = D();
  const f = S.lessonFilter;
  const shown = d.lessons.filter((l) => f === "all" || (f === "zoom" ? l.applies !== "in_person" : l.applies === "in_person"));
  const topics = [...new Set(shown.map((l) => l.topic || "Other"))].sort((a, b) => (a === "Other" ? 1 : b === "Other" ? -1 : a.localeCompare(b)));
  const filter = (key: string, label: string) =>
    `<button type="button" class="hub-tab" data-act="filter" data-filter="${key}"${f === key ? ' aria-current="page"' : ""}>${label}</button>`;
  const docs = [...d.documents].sort((a, b) => (b.year ?? 0) - (a.year ?? 0) || a.title.localeCompare(b.title));
  return `<section class="hub-card">
    <h2>What we learned last time</h2>
    <p class="hub-sub">Lessons from earlier UnConventions. The 2018 one was in person, so some of it fits a Zoom UnCon and some doesn't.</p>
    <div class="hub-filter">${filter("all", "Everything")}${filter("zoom", "Fits a Zoom UnCon")}${filter("in_person", "In person only")}</div>
    ${shown.length ? topics.map((t) => `<h3>${esc(t)}</h3><ul class="hub-list">${
      shown.filter((l) => (l.topic || "Other") === t).map(lessonItem).join("")}</ul>`).join("")
      : `<p class="hub-empty">${d.lessons.length ? "Nothing under that heading." : "No lessons written down yet."}</p>`}
    <div class="hub-row-actions">${addBtn("lessons", "Add a lesson")}</div>
  </section>
  <section class="hub-card" style="margin-top:22px">
    <h2>The old paperwork</h2>
    <p class="hub-sub">Planning documents from past UnCons. They stay where they are; this is just the list.</p>
    ${docs.length ? `<div style="overflow-x:auto"><table class="hub-table"><thead><tr><th>Document</th><th>Year</th><th>What it is</th><th></th></tr></thead><tbody>${
      docs.map((x) => `<tr>
        <td>${x.url ? `<a class="hub-a" href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.title)}</a>` : esc(x.title)}</td>
        <td>${x.year ?? ""}</td><td>${esc(x.about)}</td><td>${changeBtn("documents", x.id)}</td></tr>`).join("")}</tbody></table></div>`
      : `<p class="hub-empty">No documents listed yet.</p>`}
    <div class="hub-row-actions">${addBtn("documents", "Add a document", {}, false)}</div>
  </section>`;
}

// ---------------------------------------------------------------- People

function people(): string {
  const d = D();
  return `<section class="hub-card">
    <h2>Who's at the table</h2>
    <p class="hub-sub">The tag name is what you type after @ in any notes to give someone a to-do. For example: <strong>@${
      esc(person(S.me)?.handle ?? "Nora")} bring cookies</strong>. Contact details are for the committee only.</p>
    <div style="overflow-x:auto"><table class="hub-table"><thead><tr><th>Name</th><th>Gaggle</th><th>Email and phone</th><th>Tag</th><th>Subcommittees</th><th>Open to-dos</th><th></th></tr></thead><tbody>${
      sortedPeople().map((p) => `<tr>
        <td><strong>${esc(p.full_name || p.name)}</strong>${p.id === S.me ? " (you)" : ""}</td>
        <td>${esc(p.gaggle ?? "")}</td>
        <td>${p.email ? `<a class="hub-a" href="mailto:${esc(p.email)}">${esc(p.email)}</a>` : ""}${p.email && p.phone ? "<br>" : ""}${
          p.phone ? `<a class="hub-a" href="tel:${esc(String(p.phone).replace(/[^0-9+]/g, ""))}">${esc(p.phone)}</a>` : ""}</td>
        <td>@${esc(p.handle)}</td>
        <td>${sortedCommittees().filter((c) => (c.members as number[]).includes(p.id)).map((c) => esc(c.name)).join(", ")}</td>
        <td>${d.tasks.filter((t) => t.owner_id === p.id && !t.done).length || ""}</td>
        <td>${changeBtn("people", p.id)}</td></tr>`).join("")}</tbody></table></div>
    <div class="hub-row-actions">${addBtn("people", "Add a person")}</div>
  </section>`;
}

function links(): string {
  const rows = [...D().links].sort((a, b) => a.sort - b.sort || a.id - b.id);
  return `<section class="hub-card">
    <h2>Useful links</h2>
    <p class="hub-sub">The places we keep going back to. Each opens in a new tab.</p>
    ${rows.length ? `<ul class="hub-linklist">${rows.map((l) => `<li>
      <a class="big" href="${esc(l.url)}" target="_blank" rel="noopener">${esc(l.title)}</a>
      ${l.about ? `<span>${esc(l.about)}</span>` : ""}
      <div class="hub-item-meta">${changeBtn("links", l.id)}</div></li>`).join("")}</ul>` : `<p class="hub-empty">No links yet.</p>`}
    <div class="hub-row-actions">${addBtn("links", "Add a link", { sort: rows.length }, false)}</div>
  </section>`;
}

export function view(): string {
  switch (S.tab) {
    case "committees": return committees();
    case "meetings": return meetings();
    case "schedule": return schedule();
    case "trackers": return trackers();
    case "past": return past();
    case "people": return people();
    case "links": return links();
    default: return home();
  }
}
