/**
 * Renders the coach's record as an Obsidian folder (pure; tested). Notes link to each other
 * with [[wikilinks]] so Obsidian's graph shows the map:
 *   Coach Home -> Coach Memory, Daily/<day>, Weekly/<week>, Lifts/<lift>, Commitments, Life Areas
 *   Daily note -> its week, the lifts it mentions; Lift note -> the daily notes that mention it.
 * The DB is the source of truth; this folder can be regenerated at any time.
 */
import type { Gate } from "./types";
import type { LiftSummary } from "./lifts";
import type { AreaSummary } from "./areas";
import type { Commitment } from "./types";
import type { SessionPlan } from "./plan";
import { DETECTORS, type DetectorResult } from "./detectors";
import { engineDoc, runMd } from "./detectors/markdown";

export const VAULT_ROOT = "Coach";

export interface VaultAnalysis {
  through_date: string; created_at: string; summary: string | null;
  insights: { category: string; title: string; body: string }[];
  headline: string | null; note_md: string | null;
}
export interface VaultInput {
  generatedAt: string;
  analyses: VaultAnalysis[];                       // newest first
  memory: { content: string; updated_at: string } | null;
  reviews: { week_start: string; content: string }[];
  commitments: Commitment[];
  lifts: LiftSummary[];
  areas: AreaSummary[];
  unlocks: Gate[];
  /** Detector output + plan for the top of Coach Home and COACH_ENGINE.md (optional for old callers). */
  detectors?: DetectorResult;
  plan?: SessionPlan;
  program?: { day_name: string; exercises: number; working_sets: number; list: string[] }[];
  dayOne?: string;
}

/** The day a note is for: the morning after the last day of data it read. */
export const noteDay = (through: string) => nextDay(through);

/** ISO week label for a YYYY-MM-DD day: "2026-W48". */
export function isoWeek(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  const dayNum = d.getUTCDay() || 7;                       // Monday = 1 ... Sunday = 7
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);               // the Thursday of this ISO week
  const yearStart = Date.UTC(d.getUTCFullYear(), 0, 1);
  const week = Math.ceil(((d.getTime() - yearStart) / 864e5 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

/** Safe note name (no path separators or characters Obsidian rejects). */
export const noteName = (s: string) => s.replace(/[\\/:*?"<>|#^[\]]/g, "-").trim();

const front = (o: Record<string, string | number | null>) =>
  `---\n${Object.entries(o).filter(([, v]) => v !== null).map(([k, v]) => `${k}: ${typeof v === "string" && /[:#\-[\]{}]/.test(v) ? JSON.stringify(v) : v}`).join("\n")}\n---\n`;

function mentions(text: string, lifts: string[]) {
  const lower = text.toLowerCase();
  return lifts.filter((l) => lower.includes(l.toLowerCase()));
}

export function renderVault(v: VaultInput): Record<string, string> {
  const files: Record<string, string> = {};
  const P = (p: string) => `${VAULT_ROOT}/${p}`;
  const liftNames = v.lifts.map((l) => l.exercise);
  const mentionedIn = new Map<string, string[]>();

  // Daily notes
  const byDay = new Map<string, VaultAnalysis>();
  for (const a of v.analyses) if (!byDay.has(noteDay(a.through_date))) byDay.set(noteDay(a.through_date), a);
  const dayNo = (d: string) => (v.dayOne && d >= v.dayOne ? Math.round((Date.parse(d) - Date.parse(v.dayOne)) / 864e5) + 1 : null);
  for (const [day, a] of byDay) {
    const body = a.note_md ?? [
      a.summary ?? "",
      ...(a.insights.length ? ["", "## Insights", ...a.insights.map((i) => `- **${i.title}** (${i.category}): ${i.body}`)] : []),
    ].join("\n");
    const lifts = mentions(`${a.headline ?? ""}\n${body}`, liftNames);
    lifts.forEach((l) => mentionedIn.set(l, [...(mentionedIn.get(l) ?? []), day]));
    const made = v.commitments.filter((c) => c.created_on === day);
    const n = dayNo(day);
    files[P(`Daily/${day}.md`)] = front({ type: "coach-daily", for: day, data_through: a.through_date, day_number: n, week: isoWeek(day), created: a.created_at }) +
      `# ${day}${n ? ` (day ${n})` : " (before day one)"}${a.headline ? `: ${a.headline}` : ""}\n\n_Data through ${a.through_date}._\n\n${body.trim()}\n` +
      (made.length ? `\n## Commitments set\n${made.map((c) => `- [${c.status === "done" ? "x" : " "}] ${c.text} — *${c.target}* (check ${c.check_on})`).join("\n")}\n` : "") +
      `\n---\nWeek: [[${isoWeek(day)}]] · [[Coach Memory]] · [[Coach Home]]${lifts.length ? ` · Lifts: ${lifts.map((l) => `[[${noteName(l)}]]`).join(", ")}` : ""}\n`;
  }

  // Weekly reviews
  const weeks = new Map<string, string[]>();
  for (const day of byDay.keys()) weeks.set(isoWeek(day), [...(weeks.get(isoWeek(day)) ?? []), day]);
  for (const r of v.reviews) if (!weeks.has(isoWeek(r.week_start))) weeks.set(isoWeek(r.week_start), []);
  for (const [week, days] of weeks) {
    const review = v.reviews.find((r) => isoWeek(r.week_start) === week);
    files[P(`Weekly/${week}.md`)] = front({ type: "coach-weekly", week }) +
      `# ${week}\n\n${review ? review.content.trim() : "_No weekly review yet._"}\n\n## Days\n${[...days].sort().map((d) => `- [[${d}]]`).join("\n") || "_None_"}\n\n---\n[[Coach Home]] · [[Coach Memory]]\n`;
  }

  // Lifts
  for (const l of v.lifts) {
    const rows = [...l.exposures].reverse().map((e) => `| ${e.day}${e.flag ? ` ⚑ ${e.flag.kind.replace("_", " ")}` : ""} | ${e.day_name} | ${e.topWeight} × ${e.repsAtTop.join("/")} | ${e.flag ? "not judged" : e.e1rm} | ${e.rirLogged ? `${e.rirOnTarget}/${e.rirLogged}` : "—"} |`);
    files[P(`Lifts/${noteName(l.exercise)}.md`)] = front({ type: "coach-lift", exercise: l.exercise, best_e1rm: l.bestE1rm, sessions: l.exposures.length }) +
      `# ${l.exercise}\n\n` +
      `- Best estimated 1RM: ${l.bestE1rm ?? "—"}${l.isPr ? " (PR last session)" : ""}\n` +
      `- Trend: ${l.trendGate.ready ? `${l.e1rmPerWeek ?? `too early (${l.trendSpanDays} days of sessions)`}${l.e1rmPerWeek === null ? "" : " lb/week"}; ${l.change4w ?? "—"} since ${l.change4wFrom ?? "—"}` : `waiting for data (${l.trendGate.have} of ${l.trendGate.need} sessions)`}\n` +
      `- Usual weight jump: ${l.usualJump ?? "—"}\n` +
      `- Effort (working sets at 0-1 RIR): ${l.effort.share === null ? "—" : `${Math.round(l.effort.share * 100)}% of ${l.effort.logged}`}\n` +
      (l.goal ? `- Goal: ${l.goal.target_weight} × ${l.goal.target_reps} (e1RM ${l.goal.targetE1rm}); ${l.goal.remaining} to go${l.goal.weeksAtCurrentRate ? `, about ${l.goal.weeksAtCurrentRate} weeks at the current rate` : ""}\n` : "") +
      `\n## Sessions\n| Day | Session | Top set | e1RM | Sets at 0-1 RIR |\n|---|---|---|---|---|\n${rows.join("\n") || "| — | | | | |"}\n` +
      `\n## Mentioned in\n${(mentionedIn.get(l.exercise) ?? []).sort().reverse().map((d) => `- [[${d}]]`).join("\n") || "_Not yet_"}\n\n---\n[[Coach Home]]\n`;
  }

  // Commitments
  const line = (c: Commitment) => `| ${c.created_on} | ${c.domain} | ${c.text.replace(/\|/g, "/")} | ${c.target.replace(/\|/g, "/")} | ${c.check_on} | ${c.status}${c.status_source ? ` (${c.status_source})` : ""} | ${(c.outcome ?? "").replace(/\|/g, "/")} |`;
  const head = "| Set | Area | Commitment | Target | Check | Status | Outcome |\n|---|---|---|---|---|---|---|";
  const open = v.commitments.filter((c) => c.status === "open");
  const closed = v.commitments.filter((c) => c.status !== "open").sort((a, b) => (a.check_on < b.check_on ? 1 : -1));
  files[P("Commitments.md")] = front({ type: "coach-commitments", open: open.length, resolved: closed.length }) +
    `# Commitments\n\n## Open\n${open.length ? `${head}\n${open.map(line).join("\n")}` : "_None open_"}\n\n## Resolved\n${closed.length ? `${head}\n${closed.map(line).join("\n")}` : "_None yet_"}\n\n---\n[[Coach Home]]\n`;

  // Life areas
  files[P("Life Areas.md")] = front({ type: "coach-areas" }) + `# Life Areas\n\n` +
    (v.areas.length ? `| Area | Last 14 days | Streak | Last check-in |\n|---|---|---|---|\n${v.areas.map((a) => `| ${a.name} | ${a.kind === "number" ? `avg ${a.avg14 ?? "—"}${a.unit ? ` ${a.unit}` : ""}` : `${a.done14} of 14`} | ${a.streak} | ${a.lastDay ?? "—"} |`).join("\n")}\n` : "_No areas yet. Add them on the dashboard (Life)._\n") +
    `\n---\n[[Coach Home]]\n`;

  // Memory
  files[P("Coach Memory.md")] = front({ type: "coach-memory", updated: v.memory?.updated_at ?? null }) +
    (v.memory ? v.memory.content.trim() : "# Coach Memory\n\n_The coach writes this on its first run._") + `\n\n---\n[[Coach Home]]\n`;

  // Home (the map)
  const latest = v.analyses[0];
  const prog = v.program?.length ? `## Program (from the program file)\n${v.program.map((d) => `- **${d.day_name}**: ${d.exercises} exercises, ${d.working_sets} working sets (${d.list.join(", ")})`).join("\n")}\n\n` : "";
  files[P("Coach Home.md")] = front({ type: "coach-home", generated: v.generatedAt, day_one: v.dayOne ?? null }) +
    `# Coach Home\n\n` +
    (latest ? `**Latest note (for ${noteDay(latest.through_date)}, data through ${latest.through_date}):** ${latest.headline ?? latest.summary ?? ""} → [[${noteDay(latest.through_date)}]]\n\n` : "") +
    (v.detectors && v.plan ? `${runMd(v.detectors, v.plan)}\n` : "") + prog +
    `- [[COACH_ENGINE]]: every detector, threshold and the Watching list\n` +
    `- [[Coach Memory]]: what the coach knows about you\n- [[Commitments]]: open ${open.length}, resolved ${closed.length}\n- [[Life Areas]]\n\n` +
    `## Lifts\n${v.lifts.map((l) => `- [[${noteName(l.exercise)}]] (${l.exposures.length} sessions)`).join("\n") || "_None yet_"}\n\n` +
    `## Weeks\n${[...weeks.keys()].sort().reverse().map((w) => `- [[${w}]]`).join("\n") || "_None yet_"}\n\n` +
    `## Recent days\n${[...byDay.keys()].slice(0, 14).map((d) => `- [[${d}]]`).join("\n") || "_None yet_"}\n\n` +
    `## What the coach can do yet\n| Feature | Status |\n|---|---|\n${v.unlocks.map((u) => `| ${u.label} | ${u.ready ? "active" : `waiting: ${u.have} of ${u.need} ${u.unit}`} |`).join("\n")}\n`;
  if (v.detectors) files[P("COACH_ENGINE.md")] = front({ type: "coach-engine", generated: v.generatedAt }) + engineDoc(DETECTORS, v.detectors);
  return files;
}

function nextDay(day: string) {
  const d = new Date(`${day}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10);
}
