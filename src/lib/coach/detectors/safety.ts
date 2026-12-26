/**
 * Safety: always shown, never capped, never deduped.
 * - Any pain or injury note in the last 7 days (journal notes, session notes, skip reasons).
 * - A working set under the 1 RIR cap (0 or 0.5) on Barbell Squat or SLDL (ADR-086; was 0 RIR only).
 * Also: commitments that reached their check date (ask once whether it was done).
 */
import { addDays } from "../../time";
import { T } from "./config";
import type { Detector, DetectorInput, Flag } from "./types";
import { ev, flag, fmtD, nextSessionDue } from "./util";
import { underCap } from "../../workout";

/** "no pain", "didn't hurt", "without any pain" before a pain word: said as a negative, not a complaint. */
const NEGATED = /(?:\b(?:no|not|without|never|zero|nothing)\b|n't)\s+(?:\w+\s+)?$/i;

/** Does the text report pain or injury? A pain word counts unless it is negated right before it ("no pain"). */
export function mentionsPain(text: string): boolean {
  const re = new RegExp(T.safety.painWords.source, "gi");
  for (const m of text.matchAll(re)) {
    if (!NEGATED.test(text.slice(Math.max(0, m.index - 20), m.index))) return true;
  }
  return false;
}

function safetyRun(i: DetectorInput) {
  const flags: Flag[] = [];
  const from = addDays(i.through, -T.safety.painLookbackDays);
  const notes = [
    ...i.notes.filter((n) => n.day > from && n.day <= i.through).map((n) => ({ day: n.day, text: n.text ?? "", category: n.category })),
    ...i.sessions.filter((s) => s.day > from && s.session_note).map((s) => ({ day: s.day, text: s.session_note as string, category: null as string | null })),
    ...i.sessions.filter((s) => s.day > from).flatMap((s) => (s.skipped ?? []).flatMap((k) => (k.reason ? [{ day: s.day, text: `Skipped ${k.exercise}: ${k.reason}`, category: null as string | null }] : []))),
  ];
  // One flag per day, listing every note that day: two notes on the same day used to make two flags
  // with the same key (two reviews wanted, one "Knew this" for both, double rows in the flag log).
  const hits = notes.filter((n) => (n.category && (T.safety.painCategories as readonly string[]).includes(n.category)) || mentionsPain(n.text));
  for (const day of [...new Set(hits.map((n) => n.day))]) {
    const todays = hits.filter((n) => n.day === day);
    flags.push(flag(i, {
      key: `safety:pain:${day}`, detector: "safety", area: "safety", severity: "safety", confidence: "high",
      title: `Pain/injury noted on ${fmtD(day)}: ${todays.map((n) => `"${n.text.slice(0, 120)}"`).join(" · ")}`,
      evidence: ev(todays.map((n) => ({ label: "Note", value: n.text.slice(0, 200) })), todays.length, day, day),
      action: "Don't train through it (v7 Part 6). Skip or swap anything that loads it; if it's sharp, swelling or still there in a few days, see a doctor or physio.",
      due: nextSessionDue(i), auto_apply: false, impact: 1, magnitude: todays.length, expires: addDays(day, T.safety.painLookbackDays),
    }));
  }
  for (const lift of T.safety.pinLifts) {
    const l = i.lifts.get(lift);
    const last = l?.last;
    if (!last) continue;
    // Under the cap is under 1 RIR (ADR-086), as the call is scored (`capSessions`) and the gym shows it: 0.5 counts.
    // The key stays `safety:0rir:` (calls and history are keyed on it); the title says failure only for a 0.
    const under = i.sets.filter((s) => s.session_id === last.session_id && s.exercise === lift && !s.is_warmup && underCap(lift, s.rir));
    if (!under.length) continue;
    const zero = under.filter((s) => Number(s.rir) === 0).length;
    const n = `${under.length} working set${under.length > 1 ? "s" : ""}`;
    flags.push(flag(i, {
      key: `safety:0rir:${lift}`, detector: "safety", area: "safety", severity: "safety", confidence: "high",
      title: zero === under.length ? `${lift}: ${n} taken to failure (0 RIR) on ${fmtD(last.day)}`
        : `${lift}: ${n} under the 1 RIR cap${zero ? ` (${zero} to failure)` : ""} on ${fmtD(last.day)}`,
      evidence: ev(under.map((s) => ({ label: `Set ${s.set_no}`, value: `${s.weight} × ${s.reps} @ ${s.rir} RIR` })), under.length, last.day, last.day),
      action: `Before your next session, set the safety pins (or spotter arms) for ${T.safety.pinLifts.join(" and ")}, and stop every working set on them with at least 1 rep in reserve (1 RIR).`,
      due: nextSessionDue(i, last.day_name), auto_apply: false, impact: 1, magnitude: under.length,
    }));
  }
  return { flags };
}

function commitmentsRun(i: DetectorInput) {
  const flags: Flag[] = [];
  // The follow-through rate the coach reads (scored commitments only, by effective status); the old count
  // (every resolved one since day one, chores included) only when the adherence numbers weren't passed.
  const acc = i.accountability;
  const old = i.commitments.filter((c) => c.status !== "open" && c.status !== "dropped" && c.created_on >= i.dayOne);
  const resolved = acc ? acc.resolved : old.length;
  const done = acc ? acc.done : old.filter((c) => c.status === "done").length;
  for (const c of i.commitments.filter((x) => x.status === "open" && x.check_on <= i.today)) {
    const key = `commitment:${c.id}`;
    if (i.history.flags.some((h) => h.key === key && h.shown)) continue;    // ask once
    // The data decides when it can (ADR-045): say its verdict, don't ask.
    const e = acc?.evidence[c.id];
    const scored = e?.status ?? null;
    const verdict = scored === "done" ? "Done" : "Missed";
    flags.push(flag(i, {
      key, detector: "commitments", area: "commitments", severity: "low", confidence: "high",
      title: scored ? `"${c.text}" was due ${fmtD(c.check_on)}: your data says ${verdict.toLowerCase()}` : `Did you do it? "${c.text}" was due ${fmtD(c.check_on)}`,
      evidence: ev([{ label: "Target", value: c.target }, ...(e ? [{ label: "Data", value: e.line }] : []),
        { label: "Follow-through so far", value: resolved ? `${done} of ${resolved} done` : "no resolved commitments yet" }], resolved, c.created_on, c.check_on),
      action: scored ? `Scored ${verdict} from your data; Override it in today's check-in if that's wrong.` : "Mark it Done or Missed in today's check-in.",
      due: `today (${fmtD(i.today)})`, auto_apply: false, impact: 0.4, magnitude: 1,
    }));
  }
  // Marked Done where the data says missed (ADR-073): said once, plainly, from the second one on.
  if (acc) {
    const marked = i.commitments.filter((c) => c.status === "done" && c.status_source === "lifter" && acc.evidence[c.id]?.status);
    const against = marked.filter((c) => acc.evidence[c.id]?.status === "missed");
    const key = "commitments:self_marked";
    if (against.length >= 2 && !i.history.flags.some((h) => h.key === key && h.shown)) {
      flags.push(flag(i, {
        key, detector: "commitments", area: "commitments", severity: "low", confidence: "high",
        title: `You marked ${against.length} of ${marked.length} data-scored commitments done that your data says you missed`,
        evidence: ev(against.map((c) => ({ label: c.text.slice(0, 80), value: acc.evidence[c.id].line })), marked.length,
          against.map((c) => c.check_on).sort()[0], against.map((c) => c.check_on).sort().at(-1) ?? null),
        action: "The record counts the data now. Mark Done against it only with the reason (the check-in asks for one line).",
        due: `today (${fmtD(i.today)})`, auto_apply: false, impact: 0.3, magnitude: against.length,
        expires: addDays(i.today, 1),
      }));
    }
  }
  return { flags };
}

export const safety: Detector = {
  key: "safety", area: "safety", file: "src/lib/coach/detectors/safety.ts", run: safetyRun,
  doc: { looks: `Journal and session notes from the last ${T.safety.painLookbackDays} days; the last ${T.safety.pinLifts.join(" / ")} session.`,
    rule: `A note in category ${T.safety.painCategories.join(", ")} or a note or skip reason mentioning pain/injury words; any working set under 1 RIR (0 or 0.5; the cap, ADR-086) in the last session of ${T.safety.pinLifts.join(" or ")}.`,
    action: "Always shown (never capped or deduped): don't train through pain; safety pins, and every working set on the pinned lifts stops with 1+ rep in reserve.", source: "Owner's rule; v7 Part 6 'Don't train through injury'." },
};
export const commitments: Detector = {
  key: "commitments", area: "commitments", file: "src/lib/coach/detectors/safety.ts", run: commitmentsRun,
  doc: { looks: "Open commitments at or past their check date; what the data says about each; scored ones resolved in the last 28 days.", rule: "Once, the first run after the due date: the data's verdict when it can score it (ADR-045), else ask whether it was done; the evidence carries the follow-through rate the coach reads (scored commitments, no chores).",
    action: "Data-scored: Override in the Today check-in if wrong. Otherwise: mark it Done or Missed there.", source: "Owner's rule; ADR-013." },
};
