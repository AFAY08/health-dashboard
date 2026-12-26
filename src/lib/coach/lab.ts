/**
 * The lab notebook (ADR-083): every hypothesis the analysis opens is called by code, on a date code gives, and its
 * outcome is kept. The coach was writing "Testing:" lines with call dates it worked out itself ("short nights cost
 * you ... Called <day>", on a gate that fills a day later) and never said what became of them.
 *
 * - Each coach run stores its scan (`scanRecord`) in the run's output; the next run reads them back (`scanLog`).
 * - `labNotebook` follows every scan key that was ever a lead or a finding: open (a lead now), confirmed (a lead
 *   that became a finding), dropped (quiet now and clearly: p >= `T.lab.dropP`, or quiet on two runs in a row, so a
 *   p wobbling around the lead line doesn't open and close a hypothesis every morning), or a finding straight away.
 * - `testing`: the hypotheses the note may show as "Testing:" lines, each with a line written here and its call
 *   date: open scan leads (`callOn`, or "when more data settles it"), pattern gates still filling (`arrives`), and
 *   the weight verdict's gate, and the late-night test (ADR-085) in place of the bedtime pattern's gate. The submit
 *   checks every "Called <date>" against `callDays` (lib/analysis/note-check).
 * Pure: the same log and scan give the same notebook.
 */
import { addDays, dayLabel } from "../time";
import { T } from "./detectors/config";
import type { LateNightTest } from "./late-test";
import type { DiscoveryScan, ScanStatus } from "./scan";
import type { Gate } from "./types";

/** One stored scan (in `analyses.output.scan`): each test's status and p, and the line of each finding and lead. */
export interface ScanRecord {
  through: string;
  status: Record<string, ScanStatus>;
  p: Record<string, number | null>;
  line: Record<string, string>;
  label: Record<string, string>;
}

export type LabState = "open" | "confirmed" | "dropped" | "finding";

export interface LabEntry {
  key: string;
  label: string;
  /** The scan's newest line for it (facts, n and dates). */
  line: string;
  state: LabState;
  /** The first run it was a lead or a finding. */
  openedOn: string;
  /** The run it became a finding (confirmed, finding) or went quiet (dropped); null while open. */
  settledOn: string | null;
  /** An open lead: the morning its data gate fills (null: the gate is met, more data settles it). */
  callOn: string | null;
}

export interface TestingLine {
  key: string;
  source: "scan" | "pattern" | "weight" | "experiment";
  /** The whole line for the note, ready to copy: "Testing: <idea>: <evidence>. Called <date>." */
  line: string;
  callOn: string | null;
}

export interface LabNotebook {
  /** The first stored scan (null: the notebook starts with this run). */
  since: string | null;
  open: LabEntry[];
  /** Settled in the last `T.lab.keepDays` days, newest first. */
  settled: LabEntry[];
  /** Since the previous coach run: what opened, was confirmed, dropped, or became a finding. */
  changes: { opened: string[]; confirmed: string[]; dropped: string[]; newFindings: string[] };
  testing: TestingLine[];
  /** Every date a "Testing:" line may be called on. */
  callDays: string[];
  line: string;
}

/** The scan as stored with a run: small, and enough to follow each test from run to run. */
export function scanRecord(scan: DiscoveryScan): ScanRecord {
  const rec: ScanRecord = { through: scan.through, status: {}, p: {}, line: {}, label: {} };
  for (const x of [...scan.findings, ...scan.leads]) {
    rec.status[x.key] = x.status; rec.p[x.key] = x.p; rec.line[x.key] = x.line; rec.label[x.key] = x.label;
  }
  for (const x of scan.quiet) { rec.status[x.key] = "quiet"; rec.p[x.key] = x.p ?? null; }
  for (const x of scan.waiting) rec.status[x.key] = "waiting";
  return rec;
}

/**
 * A scan finding that is new (since the last run, or first held yesterday or today) and that no detector flag
 * covers: its label, or null. The note can't say "Nothing new today" while one exists (lib/analysis/note-check).
 */
export function newUncoveredFinding(scan: DiscoveryScan | null, lab: LabNotebook | null): string | null {
  if (!scan) return null;
  const fresh = new Set([...(lab?.changes.newFindings ?? []), ...(lab?.changes.confirmed ?? [])]);
  const f = scan.findings.find((x) => !x.covered && (fresh.has(x.key) || (x.since !== null && x.since >= addDays(scan.through, -1))));
  return f ? f.label : null;
}

/** Stored scans from past runs' outputs (newest run per day), oldest first, before `through`. */
export function scanLog(outputs: { through_date: string; output: unknown }[], through: string): ScanRecord[] {
  const byDay = new Map<string, ScanRecord>();
  for (const o of outputs) {
    const s = (o.output as { scan?: ScanRecord } | null)?.scan;
    if (!s || typeof s !== "object" || !s.status || o.through_date >= through || byDay.has(o.through_date)) continue;
    byDay.set(o.through_date, { ...s, through: o.through_date });
  }
  return [...byDay.values()].sort((a, b) => (a.through < b.through ? -1 : 1));
}

const isHit = (s: ScanStatus | undefined) => s === "finding" || s === "lead";
const called = (day: string | null) => (day ? `Called ${dayLabel(day)}.` : "Called when more data settles it.");

export function labNotebook(o: { log: ScanRecord[]; scan: DiscoveryScan | null; unlocks: Gate[]; lateTest?: Pick<LateNightTest, "testing" | "earliest"> | null }): LabNotebook {
  const L = T.lab;
  const today = o.scan ? scanRecord(o.scan) : null;
  const history = today ? [...o.log.filter((r) => r.through < today.through), today] : [...o.log];
  const now = history[history.length - 1] ?? null, prev = history.length > 1 ? history[history.length - 2] : null;
  const leadsNow = new Map((o.scan?.leads ?? []).map((x) => [x.key, x]));
  const keys = new Set(history.flatMap((r) => Object.keys(r.status).filter((k) => isHit(r.status[k]))));
  const entries: LabEntry[] = [];
  for (const key of keys) {
    const days = history.map((r) => ({ day: r.through, s: r.status[key], p: r.p[key] ?? null }));
    const first = days.find((d) => isHit(d.s))!;
    const lastHit = [...history].reverse().find((r) => isHit(r.status[key]))!;
    const label = lastHit.label?.[key] ?? key, line = lastHit.line?.[key] ?? "";
    const cur = days[days.length - 1], before = days.length > 1 ? days[days.length - 2] : null;
    // The run each current streak started (the first of the trailing run of the same kind).
    const streakStart = (ok: (s: ScanStatus | undefined) => boolean) => { let k = days.length - 1; while (k > 0 && ok(days[k - 1].s)) k--; return days[k].day; };
    let state: LabState, settledOn: string | null = null;
    if (cur.s === "finding") {
      const wasLead = days.some((d) => d.s === "lead" && d.day < streakStart((s) => s === "finding"));
      state = wasLead ? "confirmed" : "finding"; settledOn = streakStart((s) => s === "finding");
    } else if (cur.s === "lead") state = "open";
    else if ((cur.p !== null && cur.p >= L.dropP) || (before !== null && !isHit(before.s) && before.s !== undefined)) {
      state = "dropped"; settledOn = streakStart((s) => !isHit(s));
    } else state = "open"; // quiet today but borderline: still under test until it is clearly quiet
    entries.push({ key, label, line, state, openedOn: first.day, settledOn, callOn: state === "open" ? leadsNow.get(key)?.callOn ?? null : null });
  }
  const through = now?.through ?? null;
  const open = entries.filter((e) => e.state === "open").sort((a, b) => (a.openedOn < b.openedOn ? -1 : 1));
  const settled = entries.filter((e) => e.state !== "open" && e.settledOn && (!through || e.settledOn > addDays(through, -L.keepDays)))
    .sort((a, b) => ((a.settledOn as string) < (b.settledOn as string) ? 1 : -1));
  const changes = { opened: [] as string[], confirmed: [] as string[], dropped: [] as string[], newFindings: [] as string[] };
  if (now) {
    for (const e of entries) {
      const was = prev?.status[e.key], is = now.status[e.key];
      if (is === "lead" && !isHit(was)) changes.opened.push(e.key);
      // With no earlier run nothing is new "since the last run": the finding's own `since` decides (newUncoveredFinding).
      if (is === "finding" && prev && was !== "finding") (was === "lead" ? changes.confirmed : changes.newFindings).push(e.key);
      if (e.state === "dropped" && e.settledOn === now.through) changes.dropped.push(e.key);
    }
  }

  // "Testing:" lines the note may copy: open scan leads, pattern gates still filling, the weight verdict's gate.
  const testing: TestingLine[] = [];
  for (const e of open) {
    const lead = leadsNow.get(e.key);
    if (!lead) continue; // quiet today but not clearly: still open in the notebook, no line until it leads again
    testing.push({ key: e.key, source: "scan", line: `Testing: ${lead.line.replace(/\.$/, "")}; open since ${dayLabel(e.openedOn)}. ${called(e.callOn)}`, callOn: e.callOn });
  }
  // The late-night test (ADR-085) asks what the bedtime pattern asks, by the target instead of the median night: it
  // replaces that pattern's line while it waits (the pattern still runs and its gate still dates).
  const late = o.lateTest?.testing && o.lateTest.earliest ? o.lateTest : null;
  for (const g of o.unlocks) {
    if (g.ready || !g.arrives) continue;
    if (late && g.key === "pattern:bedtime_performance") continue;
    if (g.key.startsWith("pattern:")) testing.push({ key: g.key, source: "pattern", line: `Testing: ${g.label.replace(/\?$/, "")}: ${g.have} of ${g.need} ${g.unit} so far. ${called(g.arrives)}`, callOn: g.arrives });
    else if (g.key === "weight_trend") testing.push({ key: g.key, source: "weight", line: `Testing: is bodyweight moving at the goal rate: ${g.have} of ${g.need} ${g.unit}. ${called(g.arrives)}`, callOn: g.arrives });
  }
  if (late) testing.push({ key: "late_night", source: "experiment", line: late.testing as string, callOn: late.earliest });
  const callDays = [...new Set([
    ...testing.flatMap((t) => (t.callOn ? [t.callOn] : [])),
    ...o.unlocks.flatMap((g) => (g.arrives ? [g.arrives] : [])),
    ...(o.scan?.waiting ?? []).flatMap((w) => (w.callOn ? [w.callOn] : [])),
  ])].sort();

  const n = (k: number, one: string, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;
  const since = o.log.length ? o.log[0].through : null;
  const count = (s: LabState) => entries.filter((e) => e.state === s).length;
  const line = since
    ? `Lab since ${dayLabel(since)}: ${n(entries.length, "hypothesis", "hypotheses")} opened, ${count("confirmed")} confirmed, ${count("dropped")} dropped, ${open.length} open${count("finding") ? `; ${n(count("finding"), "straight finding")}` : ""}.`
    : `Lab starts with this run: ${n(open.length, "hypothesis", "hypotheses")} open${count("finding") ? `, ${n(count("finding"), "finding")}` : ""}.`;
  return { since, open, settled, changes, testing, callDays, line };
}
