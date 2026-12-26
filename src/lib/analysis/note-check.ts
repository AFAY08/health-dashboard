/**
 * The note checker (ADR-083): the submit holds the coach's words to rules the instructions state and the coach
 * kept breaking, each a 400 with a message that says exactly what to change (the coach fixes it and resubmits; it
 * can always satisfy a rule by dropping the line). Pure.
 * - A "Testing:" line is called on a date code gives (`coach.lab.callDays`: scan leads, gate arrivals) or "when more
 *   data settles it", and a weekday it names matches the date (the coach wrote "Called Tue Dec 15" on a gate that
 *   fills Wed Dec 16, and once "Thu Dec 11" for a Friday).
 * - "Nothing new today" is refused while the scan has a new finding no flag covers.
 * - No calorie numbers anywhere (ADR-045); no money, spending or a business in the note or the weekly review (ADR-044).
 * - The "Wins:" line is copied from `coach.wins` (ADR-088): a PR, a Try met or a weight-up win that isn't one of
 *   them is refused, and so is the same win twice (the Dec 12 note listed one lift's PRs twice and three PRs
 *   code never picked). A goal met or a commitment streak may still be added in words.
 */
import { addDays, dayLabel } from "../time";

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

/** A number with a calorie unit: "2,800 kcal", "300 calories", "+250 cal". */
const KCAL = /\d[\d,.]*\s*(?:k?cals?|kilocalories|calories)\b/i;
/**
 * Money and business in the morning note or the weekly review (both reach the phone or Coach). Only words with no
 * training meaning: "spending" and "savings" are left out ("spending 100 min", "time savings").
 */
const MONEY = /\$\s?\d|\bnet worth\b|\bfinances?\b|\bbusiness(?:es)?\b|\btiktok\b/i;

export interface NoteContext {
  through: string;
  /** Every day a "Testing:" line may be called on (`coach.lab.callDays`). */
  callDays: string[];
  /** A finding new since the last run that no detector flag covers (its label), or null. */
  newFinding: string | null;
  /** `coach.wins`, the only PR / Try met / weight-up wins the note may claim; undefined skips the check. */
  wins?: string[];
}

/** A win only code can give: a PR, a Try met, a weight increase earned (the kinds `coach.wins` holds). */
const CODE_WIN = /\bPR\b|\btry met\b|\bweight up\b/i;

/** The items of a note's "Wins:" line ("Wins: a; b; c."), or null when the note has none. */
export function winsItems(note: string): string[] | null {
  const line = note.split("\n").map((l) => l.trim()).find((l) => /^(?:[-*]\s*)?(?:\*\*)?wins:/i.test(l));
  if (!line) return null;
  const body = line.replace(/^(?:[-*]\s*)?(?:\*\*)?wins:(?:\*\*)?\s*/i, "");
  return body.split(";").map((s) => s.trim().replace(/\.$/, "").trim()).filter((s) => s.length > 0);
}

interface CoachWords { headline?: unknown; note_md?: unknown; memory_md?: unknown; weekly_review_md?: unknown; notices?: unknown; reviews?: unknown; weekly?: unknown }

/** The day a "Called ..." text names, near `through` ("Wed Dec 16", "Dec 16", "2026-12-16"), and the weekday it says. */
export function calledDay(text: string, through: string): { day: string; weekday: number | null } | null {
  const iso = text.match(/\b(\d{4}-\d{2}-\d{2})\b/);
  if (iso) return { day: iso[1], weekday: null };
  const m = text.match(/(?:\b(sun|mon|tue|wed|thu|fri|sat)[a-z]*\.?,?\s+)?\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})\b/i);
  if (!m) return null;
  const month = MONTHS.indexOf(m[2].toLowerCase()) + 1, date = Number(m[3]);
  // The year that puts the day nearest the run (a call is at most months ahead; December runs call January days).
  const year = Number(through.slice(0, 4));
  const pick = [year - 1, year, year + 1].map((y) => `${y}-${String(month).padStart(2, "0")}-${String(date).padStart(2, "0")}`)
    .sort((a, b) => Math.abs(Date.parse(a) - Date.parse(through)) - Math.abs(Date.parse(b) - Date.parse(through)))[0];
  return { day: pick, weekday: m[1] ? WEEKDAYS.indexOf(m[1].toLowerCase()) : null };
}

/** Every "Testing:" line of a note (bulleted or not). */
export function testingLines(note: string): string[] {
  return note.split("\n").map((l) => l.trim()).filter((l) => /^(?:[-*]\s*)?(?:\*\*)?testing:/i.test(l));
}

export function noteProblem(c: CoachWords, ctx: NoteContext): string | null {
  const text = (x: unknown) => (typeof x === "string" ? x : "");
  const notices = Array.isArray(c.notices) ? c.notices : [];
  const fields: [string, string][] = [
    ["headline", text(c.headline)], ["note_md", text(c.note_md)], ["memory_md", text(c.memory_md)], ["weekly_review_md", text(c.weekly_review_md)],
    ...notices.flatMap((n, i): [string, string][] => {
      const o = (n ?? {}) as Record<string, unknown>;
      return [[`notices[${i}].title`, text(o.title)], [`notices[${i}].action`, text(o.action)], [`notices[${i}].evidence`, typeof o.evidence === "string" ? o.evidence : JSON.stringify(o.evidence ?? "")]];
    }),
    // A composed note (ADR-090) carries the flag reviews' reasons and the week's verdict and next focus word for word.
    ...(Array.isArray(c.reviews) ? c.reviews : []).map((r, i): [string, string] => [`reviews[${i}].reason`, text((r as Record<string, unknown> | null)?.reason)]),
    ...(c.weekly && typeof c.weekly === "object" ? [["weekly.verdict", text((c.weekly as Record<string, unknown>).verdict)], ["weekly.next", text((c.weekly as Record<string, unknown>).next)]] as [string, string][] : []),
  ];
  for (const [name, value] of fields) {
    const k = value.match(KCAL);
    if (k) return `coach.${name} has a calorie number ("${k[0]}"): no calorie numbers anywhere (ADR-045); remove it`;
  }
  // Everything that reaches the note or the weekly review (Coach Memory is the coach's own).
  for (const [name, value] of fields.filter(([n]) => n !== "memory_md")) {
    const m = value.match(MONEY);
    if (m) return `coach.${name} mentions money or a business ("${m[0]}"): the morning note and the weekly review are health and habits only (ADR-044); remove it`;
  }
  const note = text(c.note_md);
  const allowed = new Set(ctx.callDays);
  for (const line of testingLines(note)) {
    const short = line.length > 70 ? `${line.slice(0, 70)}…` : line;
    const at = line.search(/\bcalled\b/i);
    if (at < 0) return `coach.note_md: a "Testing:" line needs "Called <date>" with a date from coach.lab.testing or coach.unlocks (arrives), or "Called when more data settles it": ${short}`;
    const call = line.slice(at);
    if (/when more data settles it/i.test(call)) continue;
    const d = calledDay(call, ctx.through);
    if (!d) return `coach.note_md: a "Testing:" line's "Called ..." isn't a date: copy one from coach.lab.testing, or write "Called when more data settles it": ${short}`;
    const wd = new Date(`${d.day}T12:00:00Z`).getUTCDay();
    if (d.weekday !== null && d.weekday !== wd) return `coach.note_md: a "Testing:" line is called on ${call.replace(/^called\s+/i, "").replace(/\.\s*$/, "")}, but ${d.day} is ${dayLabel(d.day)}: copy dates from coach.calendar or coach.lab.testing`;
    if (!allowed.has(d.day)) {
      const near = [...allowed].filter((x) => x > ctx.through && x <= addDays(ctx.through, 60)).slice(0, 4).map(dayLabel).join(", ");
      return `coach.note_md: a "Testing:" line is called ${dayLabel(d.day)}, a date no gate gives: copy the line from coach.lab.testing (dates: ${near || "none open"}), write "Called when more data settles it", or drop the line: ${short}`;
    }
  }
  const items = ctx.wins ? winsItems(note) : null;
  if (items && ctx.wins) {
    const known = new Set(ctx.wins.map((w) => w.replace(/\.$/, "").trim()));
    const list = ctx.wins.length ? ctx.wins.join("; ") : "none this week";
    const seen = new Set<string>();
    for (const it of items) {
      if (seen.has(it)) return `coach.note_md: the Wins line has "${it}" twice: copy coach.wins as it is (${list})`;
      seen.add(it);
      if (CODE_WIN.test(it) && !known.has(it)) {
        return `coach.note_md: the Wins line has "${it}", which isn't in coach.wins: copy coach.wins as it is (${list}), or drop the Wins line`;
      }
    }
  }
  if (ctx.newFinding && /nothing new today/i.test(note)) {
    return `coach.note_md says "Nothing new today" but coach.scan has a new finding no flag covers (${ctx.newFinding}): say it in "What you might not have noticed", with its numbers, or say why it doesn't hold`;
  }
  return null;
}
