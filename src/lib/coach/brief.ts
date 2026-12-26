/**
 * The brief (ADR-090): code writes the morning note's facts, and says each one once.
 *
 * Sixteen notes (Nov 27 to Dec 12) showed the cost of the old split, where code computed a `line` and the AI copied it
 * into a note under 920 lines of rules: the Squat cap was in 14 of 16 notes with no change in how the lifter squatted,
 * "loaded heavier than its Try" in 9, the Cable Crunch reminder in 8, and the newest notes were mostly copied lines
 * ("Theil-Sen slope", "set at under 1%"). Here code composes those facts itself, in plain words, and keeps a record
 * of what it said (`BriefRecord`, stored with each run as `output.brief`): an item is shown again only when its
 * numbers change. The AI's own findings (`coach.notices`) and flag reviews are rendered into the same note
 * (`noteMd`), so the AI spends its run on judgment, not transcription.
 *
 * Pure, and typed loosely on purpose: it reads the built coach (`CoachContext`) at submit and the compacted input
 * the coach run receives (the preview, `coach.brief`), and the replay runs it on stored inputs.
 */
import { addDays, dayLabel } from "../time";

type Obj = Record<string, unknown>;

/** One thing the brief can say. `fp` is its fingerprint: the same key with the same fp is not said twice in a row. */
export interface BriefItem { key: string; fp: string; section: BriefSection; md: string; title?: string }
export type BriefSection = "wins" | "noticed" | "flags" | "habits" | "proposals" | "reminders";
/** What a run's brief held (shown or held back), stored as `analyses.output.brief`; the next run reads it. */
export interface BriefRecord { through: string; items: { key: string; fp: string }[] }

export interface Brief {
  through: string;
  /** Today's focus: the call in one line (always shown). */
  focus: string;
  /** The call's flag key, so its review sits under the focus instead of in Flags. */
  focusKey: string | null;
  /** The next session: the day and the one lift that matters (always shown). */
  next: string;
  /** New or changed since the last run's brief. */
  shown: BriefItem[];
  /** Unchanged since the last run: not repeated (flags are named in one "Still open" line). */
  held: BriefItem[];
  record: BriefRecord;
}

/** The fields the brief reads, from the built coach or the compacted input (all optional: a missing part is skipped). */
export interface BriefCoach {
  through?: string;
  call?: Obj | null;
  calls?: { current?: Obj | null } | null;
  cap?: { exercise: string; kept: number; of: number }[] | null;
  plan?: PlanLike | null;
  /** The session after today's (code builds it on a lift day): named when today's is already logged. */
  planAfterToday?: PlanLike | null;
  suggestions?: { items?: { exercise: string; day_name?: string; sets?: { weight: number; reps: number }[]; weight_up?: string | null }[] } | null;
  weightUp?: { items?: { exercise: string; day_name?: string; sessions?: number | null }[] } | null;
  calendar?: { day: string; label: string; rel: string }[] | null;
  wins?: string[] | null;
  detectors?: { flags?: Flagish[]; reminders?: Flagish[]; proposals?: { title: string; detail?: string | null }[]; openProposals?: { title: string; detail?: string | null }[] } | null;
  habits?: { habits?: HabitLike[] } | null;
  progress?: { read?: string | null; up?: unknown[]; held?: unknown[]; down?: unknown[]; spanDays?: number | null } | null;
  weight?: { verdict?: string | null; line?: string | null } | null;
  scan?: { findings?: { key: string; line: string; covered?: string | null }[] } | null;
  lab?: { changes?: { confirmed?: string[]; dropped?: string[] }; settled?: { key: string; label: string; line: string; state: string }[];
    testing?: { key: string; source: string; line: string; callOn: string | null }[] } | null;
  audit?: { dataFixes?: { key: string; problem: string; fix: string }[] } | null;
  probe?: { line?: string | null; running?: Obj[] | Obj | null; next?: Obj | null; opens?: Obj | null } | null;
  loggedSinceThrough?: { day: string; day_name: string }[] | null;
}

interface PlanLike { day_name?: string | null; dueDate?: string | null; exercises?: { exercise: string; last?: string | null }[] }
interface Flagish {
  key: string; title: string; action?: string; due?: string; severity?: string; magnitude?: number | null;
  evidence?: { numbers?: { label: string; value: unknown; unit?: string | null }[]; n?: number; from?: string | null; to?: string | null };
}
interface HabitLike { name: string; days: number; streak: number; best: number; missed7: number; days7: number; yesterday: string; news: boolean }

/** Past runs' records older than this are not "already said": after a long gap everything is new again. */
export const BRIEF_MEMORY_DAYS = 7;

/** The newest stored brief before `through` (from past runs' outputs, any order) within BRIEF_MEMORY_DAYS, or null. */
export function priorBrief(outputs: unknown[], through: string): BriefRecord | null {
  let best: BriefRecord | null = null;
  const oldest = addDays(through, -BRIEF_MEMORY_DAYS);
  for (const o of outputs) {
    const b = (o as { brief?: BriefRecord } | null | undefined)?.brief;
    if (!b || typeof b.through !== "string" || !Array.isArray(b.items) || b.through >= through || b.through < oldest) continue;
    if (!best || b.through > best.through) best = b;
  }
  return best;
}

/** At most this many "Testing:" lines in a note. */
export const MAX_TESTING = 3;

const short = (lift: string) => lift.replace(/^Barbell /, "");
const trySets = (sets: { weight: number; reps: number }[] | undefined) => (sets?.length ? sets.map((s) => `${s.weight}-${s.reps}`).join(" | ") : null);

function dayText(day: string | null | undefined, calendar: BriefCoach["calendar"]): string {
  if (!day) return "";
  const c = (calendar ?? []).find((x) => x.day === day);
  const rel = c && (c.rel === "today" || c.rel === "tomorrow") ? ` (${c.rel})` : "";
  return `${c?.label ?? dayLabel(day)}${rel}`;
}

/** The Try for `lift` on the plan's day type: the coach's change when there is one, else the engine's. */
function tryFor(c: BriefCoach, lift: string, changed: Changed) {
  if (changed[lift]) return { sets: changed[lift].sets, reason: changed[lift].reason, weightUp: null as string | null };
  const it = (c.suggestions?.items ?? []).find((x) => x.exercise === lift && (!x.day_name || x.day_name === c.plan?.day_name));
  return { sets: it?.sets, reason: null as string | null, weightUp: it?.weight_up ?? null };
}

/** Exercises whose Try the coach changed this run, with the sets and its reason. */
export type Changed = Record<string, { sets: { weight: number; reps: number }[]; reason: string }>;

function focusLine(c: BriefCoach): { line: string; key: string | null } {
  const call = (c.calls?.current ?? c.call ?? null) as { key?: string; action?: string; number?: string | null } | null;
  if (!call?.action) return { line: "Run the plan.", key: null };
  const key = typeof call.key === "string" ? call.key : null;
  if (key?.startsWith("safety:0rir:")) {
    const lift = key.slice("safety:0rir:".length);
    const cap = (c.cap ?? []).find((x) => x.exercise === lift);
    if (cap) return { key, line: `${short(lift)}: rack every working set with a rep left (1 RIR). You kept that on ${cap.kept} of your last ${cap.of} ${short(lift)} sessions.` };
  }
  const n = call.number && !call.action.includes(call.number) && call.number.length <= 120 ? ` (${call.number})` : "";
  return { key, line: `${call.action.replace(/\.$/, "")}${n}.` };
}

/** The lift that matters next session: the call's, a lift whose Try the coach changed, one whose weight goes up next time, else the first. */
function nextLine(c: BriefCoach, through: string, changed: Changed, focusKey: string | null): string {
  const p = c.plan;
  if (!p?.day_name) return "No session planned yet: set your split in Settings → Profile.";
  const when = dayText(p.dueDate, c.calendar);
  const head = `**${p.day_name}${when ? `, ${when}` : ""}.**`;
  // Logged this morning, before the run (the lifter can train first): its review comes with tomorrow's run.
  const logged = (c.loggedSinceThrough ?? []).find((x) => x.day_name === p.day_name && x.day === addDays(through, 1));
  if (logged) {
    const done = `${p.day_name} is already logged (${dayLabel(logged.day)}); it is reviewed tomorrow.`;
    // Then the session after it (its Try lands the day before, so this names last time's sets).
    return c.planAfterToday?.day_name ? `${done}\n${nextLine({ ...c, plan: c.planAfterToday, planAfterToday: null, loggedSinceThrough: [] }, through, changed, focusKey)}` : done;
  }
  const lifts = (p.exercises ?? []).map((e) => e.exercise);
  const callLift = focusKey?.startsWith("safety:0rir:") ? focusKey.slice(12) : null;
  const upNext = (c.weightUp?.items ?? []).filter((w) => (!w.day_name || w.day_name === p.day_name) && w.sessions === 0).map((w) => w.exercise);
  const pick = [callLift, ...Object.keys(changed), ...upNext].find((l) => l && lifts.includes(l)) ?? lifts[0];
  if (!pick) return head;
  const t = tryFor(c, pick, changed);
  const sets = trySets(t.sets);
  const last = (p.exercises ?? []).find((e) => e.exercise === pick)?.last;
  // No Try yet (they are made the day before the session): last time's sets, which the Try will build on.
  const what = sets ?? (last ? `last time ${last}; the Try lands in the logger the day before` : "the logger's numbers");
  const why = t.reason ? ` (${t.reason.replace(/\.$/, "")})` : "";
  const up = t.weightUp && /next time|next session/i.test(t.weightUp) ? ` ${t.weightUp.replace(/\.$/, "")}.` : "";
  return `${head} ${pick}: ${what}${why}.${up}\nThe rest are in the logger.`;
}

const nums = (f: Flagish) => (f.evidence?.numbers ?? []).map((x) => `${x.label}: ${String(x.value)}${x.unit ? ` ${x.unit}` : ""}`).join("; ");

function flagMd(f: Flagish): string {
  const ev = nums(f);
  const span = f.evidence?.from && f.evidence?.to && f.evidence.from !== f.evidence.to ? `, ${dayLabel(f.evidence.from)} to ${dayLabel(f.evidence.to)}` : "";
  const n = f.evidence?.n ? ` (n = ${f.evidence.n}${span})` : "";
  return `**${f.title}**${ev ? ` ${ev}${n}.` : ""}${f.action ? ` Do: ${f.action.replace(/\.$/, "")}.` : ""}${f.due ? ` By: ${f.due}.` : ""}`;
}

function habitMd(h: HabitLike): string {
  const y = h.yesterday === "done" ? "yesterday done" : h.yesterday === "not_done" ? "yesterday not done" : h.yesterday === "not_ticked" ? "yesterday not ticked" : h.yesterday === "not_in_yet" ? "yesterday not in yet" : "";
  if (h.days < 7) return `${h.name} (day ${h.days}): ${[h.missed7 ? `missed ${h.missed7} of ${h.days7} so far` : "", y].filter(Boolean).join(", ")}.`;
  if (h.yesterday === "done" && h.missed7 === 0) return `${h.name}: ${h.streak} days in a row (best ${h.best}).`;
  return `${h.name}: missed ${h.missed7} of ${h.days7} this week${y ? `, ${y}` : ""}.`;
}

const READ: Record<string, string> = { working: "yes", going_backwards: "going backwards", unclear: "not clear yet" };

/** Every item the brief could say today, before the record decides what is new. */
export function briefItems(c: BriefCoach): BriefItem[] {
  const items: BriefItem[] = [];
  for (const w of c.wins ?? []) items.push({ key: `win:${w}`, fp: w, section: "wins", md: w.replace(/\.$/, "") });
  const pr = c.progress;
  if (pr?.read) {
    const up = pr.up?.length ?? 0, total = up + (pr.held?.length ?? 0) + (pr.down?.length ?? 0);
    items.push({ key: "progress", fp: pr.read, section: "noticed", md: `**Is it working: ${READ[pr.read] ?? pr.read}.** ${up} of ${total} lifts up and ${pr.down?.length ?? 0} down${pr.spanDays ? ` over ${pr.spanDays} days` : ""}.` });
  }
  if (c.weight?.line) items.push({ key: "weight", fp: c.weight.verdict ?? "gate", section: "noticed", md: `Bodyweight: ${c.weight.line.replace(/\.$/, "")}.` });
  for (const f of c.scan?.findings ?? []) if (!f.covered) items.push({ key: `scan:${f.key}`, fp: f.key, section: "noticed", md: `**New in your data:** ${f.line.replace(/\.$/, "")}.` });
  const ch = c.lab?.changes;
  for (const k of [...(ch?.confirmed ?? []), ...(ch?.dropped ?? [])]) {
    const e = (c.lab?.settled ?? []).find((x) => x.key === k);
    if (!e) continue;
    items.push({ key: `settled:${k}`, fp: e.state, section: "noticed", md: e.state === "dropped" ? `Settled: ${e.label}: dropped, quiet now.` : `Settled: ${e.label}: confirmed (${e.line.replace(/\.$/, "")}).` });
  }
  // What the analysis is testing (the owner, 2026-12-11: show it), code's lines with their call dates: the scan's
  // open leads, then the late-night test; at most 3, said when a test opens or its call date moves. The gates
  // that only count data in (patterns, the weight gate) stay on Coach → History.
  const tests = (c.lab?.testing ?? []).filter((t) => t.source === "scan" || t.source === "experiment")
    .sort((a, b) => (a.source === b.source ? 0 : a.source === "scan" ? -1 : 1)).slice(0, MAX_TESTING);
  for (const t of tests) items.push({ key: `testing:${t.key}`, fp: t.callOn ?? "open", section: "noticed", md: t.line.replace(/\.$/, "") + "." });
  const pb = c.probe;
  const runningProbes = Array.isArray(pb?.running) ? pb.running : pb?.running ? [pb.running] : [];
  if (pb?.line && (runningProbes.length || pb.next)) items.push({ key: "probe", fp: JSON.stringify([runningProbes, (pb.next as { name?: string } | null)?.name ?? null]), section: "noticed", md: pb.line.replace(/\.$/, "") + "." });
  for (const d of c.audit?.dataFixes ?? []) items.push({ key: `fix:${d.key}`, fp: d.key, section: "noticed", md: `To fix: ${d.problem.replace(/\.$/, "")}. ${d.fix.replace(/\.$/, "")}.` });
  for (const f of c.detectors?.flags ?? []) {
    // Same flag, same numbers: already said (a goal flag's dates move every day while its numbers don't).
    items.push({ key: f.key, fp: `${f.severity ?? ""}|${nums(f)}`, section: "flags", md: flagMd(f), title: f.title });
  }
  for (const h of c.habits?.habits ?? []) if (h.news) items.push({ key: `habit:${h.name}`, fp: `${h.yesterday}|${h.missed7}/${h.days7}|${h.streak}`, section: "habits", md: habitMd(h) });
  for (const p of [...(c.detectors?.proposals ?? []), ...(c.detectors?.openProposals ?? [])]) {
    items.push({ key: `proposal:${p.title}`, fp: p.title, section: "proposals", md: `**${p.title}**${p.detail ? `: ${p.detail.replace(/\.$/, "")}` : ""}. Accept or reject it in your check-in.` });
  }
  for (const r of c.detectors?.reminders ?? []) items.push({ key: `reminder:${r.key}`, fp: r.key, section: "reminders", md: r.title });
  // One item per key (a proposal both new and open, two wins with one text).
  const seen = new Set<string>();
  return items.filter((i) => (seen.has(i.key) ? false : (seen.add(i.key), true)));
}

/**
 * Today's brief. `prior` is the last run's record (null: everything is new). `changed` are the coach's Try changes
 * this run (known at submit; empty in the preview).
 */
export function composeBrief(c: BriefCoach, through: string, prior: BriefRecord | null, changed: Changed = {}): Brief {
  const { line: focus, key: focusKey } = focusLine(c);
  const before = new Map((prior?.items ?? []).map((i) => [i.key, i.fp]));
  const all = briefItems(c).filter((i) => i.key !== focusKey);
  const shown = all.filter((i) => before.get(i.key) !== i.fp);
  const held = all.filter((i) => before.get(i.key) === i.fp);
  return { through, focus, focusKey, next: nextLine(c, through, changed, focusKey), shown, held, record: { through, items: all.map((i) => ({ key: i.key, fp: i.fp })) } };
}

/**
 * The brief as the coach run sees it (`coach.brief` in the input): what the note will already say, so the coach adds
 * only what is missing. `said` is new today; `alreadySaid` was in a recent note unchanged and stays out of today's.
 */
export function briefPreview(b: Brief) {
  return {
    focus: b.focus, next: b.next,
    said: b.shown.map((i) => ({ section: i.section, md: i.md })),
    alreadySaid: b.held.map((i) => i.title ?? i.md),
  };
}

/** The coach's own findings, as the AI sends them (`coach.notices`). */
export interface NoticeLike { title: string; evidence: string; action: string; due: string }
/** The AI's review of a flag (`coach.reviews`). */
export interface ReviewLike { flag_key: string; verdict: string; reason: string }

const VERDICT: Record<string, string> = { agree: "Coach agrees", context: "Coach adds", disagree: "Coach disagrees" };

/** The note: the brief plus the coach's findings and flag reviews. Sections with nothing to say are left out. */
export function noteMd(b: Brief, words: { notices?: NoticeLike[]; reviews?: ReviewLike[] } = {}): string {
  const review = new Map((words.reviews ?? []).map((r) => [r.flag_key, r]));
  const by = (s: BriefSection) => b.shown.filter((i) => i.section === s);
  const out: string[] = [];
  const focusReview = b.focusKey ? review.get(b.focusKey) : undefined;
  const wins = by("wins").map((i) => i.md);
  out.push(["## Today's focus", b.focus,
    ...(focusReview && focusReview.verdict !== "agree" ? [`${VERDICT[focusReview.verdict] ?? "Coach"}: ${focusReview.reason}`] : []),
    ...(wins.length ? [`Wins: ${wins.join("; ")}.`] : [])].join("\n"));
  const noticed = [
    ...(words.notices ?? []).map((n) => `**${n.title.replace(/\.$/, "")}.** ${n.evidence.replace(/\.$/, "")}.\nDo: ${n.action.replace(/\.$/, "")}. By: ${n.due}.`),
    ...by("noticed").map((i) => i.md),
  ];
  if (noticed.length) out.push(["## What you might not have noticed", ...noticed].join("\n\n"));
  const flags = by("flags").map((i) => {
    const r = review.get(i.key);
    return r ? `${i.md}\n${VERDICT[r.verdict] ?? "Coach"}: ${r.reason}` : i.md;
  });
  const still = b.held.filter((i) => i.section === "flags").map((i) => i.title ?? i.key);
  if (flags.length || still.length) out.push(["## Flags", ...flags, ...(still.length ? [`Still open, nothing new since the last note: ${still.join("; ")} (on Coach).`] : [])].join("\n\n"));
  out.push(`## Next session\n${b.next}`);
  const sec = (s: BriefSection, h: string, bullet = true) => { const x = by(s); if (x.length) out.push([`## ${h}`, ...x.map((i) => (bullet ? `- ${i.md}` : i.md))].join("\n")); };
  sec("habits", "Habits");
  sec("proposals", "Proposed changes");
  sec("reminders", "Reminders");
  return out.join("\n\n") + "\n";
}

/** The run's summary line (under the headline on Coach) when the coach sends none: the next session, without markdown. */
export function briefSummary(b: Brief): string {
  return b.next.split("\n")[0].replace(/\*\*/g, "").trim();
}

/** A one-line headline when the coach sends none: its top finding, else a new flag, else the focus. */
export function briefHeadline(b: Brief, notices: { title: string }[] = []): string {
  const h = notices[0]?.title ?? b.shown.find((i) => i.section === "flags")?.title ?? b.focus;
  return h.length <= 200 ? h : `${h.slice(0, 197)}…`;
}

/** The week's review (Monday's run): the coach's verdict and next focus around code's scorecard, plan and analysis lines. */
export interface WeekLike { lines?: string[]; label?: string }
export function weeklyMd(c: { week?: WeekLike | null; audit?: Record<string, unknown> | null; probe?: { line?: string | null } | null; scan?: { line?: string | null } | null; lab?: { line?: string | null } | null },
  words: { verdict: string; next: string }): string {
  const line = (x: unknown) => (x && typeof x === "object" && typeof (x as { line?: unknown }).line === "string" ? (x as { line: string }).line : null);
  const a = c.audit ?? {};
  const plan = [line(a.phase), line(a.volume), c.probe?.line ?? null, line(a.time), line(a.conditioning),
    ...(Array.isArray(a.dataFixes) ? (a.dataFixes as { problem: string; fix: string }[]).map((d) => `To fix: ${d.problem.replace(/\.$/, "")}. ${d.fix}`) : [])].filter((x): x is string => !!x);
  const tested = [c.scan?.line ?? null, c.lab?.line ?? null].filter((x): x is string => !!x);
  return [
    `## Is it working?\n${words.verdict}`,
    `## The week${c.week?.label ? `: ${c.week.label}` : ""}\n${(c.week?.lines ?? []).map((l) => `- ${l}`).join("\n") || "- No scorecard this week."}`,
    `## Next week\n${words.next}`,
    ...(plan.length ? [`## The plan\n${plan.map((l) => `- ${l}`).join("\n")}`] : []),
    ...(tested.length ? [`## What the analysis tested\n${tested.map((l) => `- ${l}`).join("\n")}`] : []),
  ].join("\n\n") + "\n";
}
