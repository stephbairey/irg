// "@firstname" tagging, shared by the server (which turns tagged lines into
// to-dos) and the browser (which draws the tags as chips). Pure functions only.
//
// The rule: one line with @Nora in it is one to-do for Nora. The to-do's
// wording is the line without the tags. Several names on a line make one
// to-do each. A name that matches nobody makes nothing.

/** "@" must start the word, so an email address (a@b.org) is not a tag. */
export const TAG = /(^|[^\w@])@([A-Za-z][A-Za-z0-9-]*)/g;

export const HANDLE = /^[A-Za-z][A-Za-z0-9-]{0,29}$/;

export const normHandle = (h: string) => h.replace(/-+$/, "").toLowerCase();

export interface Tagged {
  person_id: number;
  title: string;
}

/** The to-do wording for a line once its tags are taken out. */
export function titleOf(rest: string): string {
  let t = rest.replace(/\s+/g, " ").trim();
  // Leading list markers: "- ", "* ", "1. ", "[ ] ", in any combination.
  for (let i = 0; i < 4; i++) t = t.replace(/^(?:[-*•]|\d+[.)]|\[[ xX]?\])\s*/, "");
  t = t.replace(/^[\s,:;.\-–]+/, "").replace(/[\s,:;\-–]+$/, "");
  if (!t) return "";
  return (t[0].toUpperCase() + t.slice(1)).slice(0, 300);
}

/**
 * handles: lower-case handle -> person id.
 * Returns the to-dos the text asks for, in order, and the @names nobody has.
 */
export function parseMentions(text: string, handles: Map<string, number>) {
  const entries: Tagged[] = [];
  const unknown: string[] = [];
  const seen = new Set<string>();
  for (const line of (text || "").split("\n")) {
    const people: number[] = [];
    const rest = line.replace(TAG, (whole, before: string, name: string) => {
      const id = handles.get(normHandle(name));
      if (id === undefined) {
        if (!unknown.includes(name)) unknown.push(name);
        return whole;
      }
      if (!people.includes(id)) people.push(id);
      return before;
    });
    if (!people.length) continue;
    const title = titleOf(rest);
    if (!title) continue;
    for (const person_id of people) {
      const key = `${person_id}\n${title}`;
      if (seen.has(key)) continue;
      seen.add(key);
      entries.push({ person_id, title });
    }
  }
  return { entries, unknown };
}
