/**
 * Repeated skips: the same exercise marked skipped (Log > Workout "Skip") 2+ times in 21 days.
 * One skip is a choice; a pattern means the program and what you actually do have split, so the
 * lift should be kept on purpose or swapped. Pain in a skip reason is a safety flag (safety.ts).
 */
import { addDays } from "../../time";
import { T } from "./config";
import type { Detector, DetectorInput, Flag } from "./types";
import { ev, flag, fmtD, nextSessionDue } from "./util";

function run(i: DetectorInput) {
  const from = addDays(i.through, -T.skips.days);
  const by = new Map<string, { day: string; day_name: string; reason: string | null }[]>();
  for (const s of i.sessions) {
    if (s.day <= from || s.day > i.through) continue;
    for (const k of s.skipped ?? []) by.set(k.exercise, [...(by.get(k.exercise) ?? []), { day: s.day, day_name: s.day_name, reason: k.reason }]);
  }
  const flags: Flag[] = [];
  for (const [exercise, list] of by) {
    if (list.length < T.skips.count) continue;
    const dayName = list.at(-1)!.day_name;
    const scheduled = i.sessions.filter((s) => s.day > from && s.day <= i.through && s.day_name === dayName).length;
    const sorted = [...list].sort((a, b) => (a.day < b.day ? -1 : 1));
    // Back on track: done in the last sessions of its day type since the last skip (a one-off, not a split).
    const doneSince = i.sessions.filter((s) => s.day > sorted.at(-1)!.day && s.day <= i.through && s.day_name === dayName
      && !(s.skipped ?? []).some((k) => k.exercise === exercise)).length;
    if (doneSince >= T.skips.clearAfter) continue;
    flags.push(flag(i, {
      key: `skips:${exercise}`, detector: "skips", area: "training", severity: "medium", confidence: "high",
      title: `${exercise}: skipped ${list.length} of the last ${scheduled} ${dayName} sessions`,
      evidence: ev(sorted.map((k) => ({ label: fmtD(k.day), value: k.reason ?? "no reason given" })), list.length, sorted[0].day, sorted.at(-1)!.day),
      action: `Decide on ${exercise}: do it next ${dayName} session, or swap it for a movement with the same action in Settings > Training program. If it's pain, say so in a note.`,
      due: nextSessionDue(i, dayName), auto_apply: false, impact: 0.5, magnitude: list.length,
    }));
  }
  return { flags };
}

export const skips: Detector = {
  key: "skips", area: "training", file: "src/lib/coach/detectors/skips.ts", run,
  doc: {
    looks: "Exercises marked skipped in Log > Workout, with their reasons.",
    rule: `The same exercise skipped ${T.skips.count}+ times in ${T.skips.days} days, unless it was done in the ${T.skips.clearAfter} sessions of its day type since the last skip. A skip reason with a pain word is a safety flag instead (Safety).`,
    action: "Keep it on purpose (do it next session) or swap it for a movement with the same action.",
    source: "Owner's rule (derivation). v7 reads a skipped lift as an order change for that session; it doesn't define repeated skips.",
  },
};
