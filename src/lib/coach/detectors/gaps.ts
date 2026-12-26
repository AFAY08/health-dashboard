/**
 * Data gaps: flag the gap itself (since day one, last 7 days): working sets without RIR,
 * missing weigh-ins, fewer than 5 of 7 nights tracked, a planned session day with no session.
 */
import { addDays, eachDay } from "../../time";
import { T } from "./config";
import type { Detector, DetectorInput, Flag } from "./types";
import { ev, flag, fmtD, nextSessionDue, weekday } from "./util";

function run(i: DetectorInput) {
  const flags: Flag[] = [];
  const from = [addDays(i.through, -6), i.dayOne].sort().at(-1)!;
  if (from > i.through) return { flags };
  const days = eachDay(from, i.through);
  const scale = days.length / 7;

  const working = i.sets.filter((s) => !s.is_warmup && s.day >= from);
  const noRir = working.filter((s) => s.rir === null);
  if (noRir.length) {
    const byEx = [...new Set(noRir.map((s) => s.exercise))];
    flags.push(flag(i, {
      key: "gap:rir", detector: "gaps", area: "data", severity: "medium", confidence: "high",
      title: `${noRir.length} of ${working.length} working sets have no RIR`,
      evidence: ev([{ label: "Sets without RIR", value: noRir.length }, { label: "Lifts", value: byEx.slice(0, 6).join(", ") }], working.length, from, i.through),
      action: "Log RIR on every working set: without it progression and stalls can't be judged.",
      due: nextSessionDue(i), auto_apply: false, impact: 0.6, magnitude: noRir.length / Math.max(1, working.length),
    }));
  }

  const weighed = new Set(i.weights.filter((w) => w.day >= from && w.day <= i.through).map((w) => w.day));
  const needW = Math.ceil(T.gaps.weighInsPer7 * scale);
  if (weighed.size < needW) {
    flags.push(flag(i, {
      key: "gap:weigh_in", detector: "gaps", area: "data", severity: "low", confidence: "high",
      title: `Weighed in ${weighed.size} of ${days.length} days`,
      evidence: ev([{ label: "Weigh-ins", value: weighed.size, baseline: needW }, { label: "Missing", value: days.filter((d) => !weighed.has(d)).map(fmtD).join(", ") }], days.length, from, i.through),
      action: `Weigh in every morning after the bathroom, before eating: the weight-rate check needs ${T.weightTrend.minWeighIns} weigh-ins since day one.`,
      due: "tomorrow morning", auto_apply: false, impact: 0.4, magnitude: needW - weighed.size,
    }));
  }

  const nights = new Set(i.nights.filter((n) => n.day >= from && n.day <= i.through).map((n) => n.day));
  const needN = Math.ceil(T.gaps.nightsPer7 * scale);
  if (nights.size < needN) {
    flags.push(flag(i, {
      key: "gap:sleep", detector: "gaps", area: "data", severity: "low", confidence: "high",
      title: `Sleep tracked ${nights.size} of ${days.length} nights`,
      evidence: ev([{ label: "Nights tracked", value: nights.size, baseline: needN }, { label: "Missing", value: days.filter((d) => !nights.has(d)).map(fmtD).join(", ") }], days.length, from, i.through),
      action: "Wear the watch to bed every night (charge it during your morning routine).",
      due: "tonight", auto_apply: false, impact: 0.4, magnitude: needN - nights.size,
    }));
  }

  if (i.schedule.size) {
    const trained = new Set(i.sessions.map((s) => s.day));
    for (const d of days) {
      const planned = i.schedule.get(weekday(d));
      if (!planned || trained.has(d)) continue;
      flags.push(flag(i, {
        key: `gap:session:${d}`, detector: "gaps", area: "training", severity: "medium", confidence: "medium",
        title: `No session logged on ${fmtD(d)} (a ${planned} day)`,
        evidence: ev([{ label: "Planned", value: planned }, { label: "Logged", value: 0 }], 1, d, d),
        action: `If you trained, log it in Log > Workout; if not, do ${planned} next (the plan picks the day trained least recently) and add a note if it was time off.`,
        due: nextSessionDue(i, planned), auto_apply: false, impact: 0.5, magnitude: 1, expires: addDays(d, 7),
      }));
    }
  }
  return { flags };
}

export const gaps: Detector = {
  key: "gaps", area: "data", file: "src/lib/coach/detectors/gaps.ts", run,
  doc: { looks: "The last 7 days since day one: working sets, weigh-ins, nights, the split from Settings → Profile (schedule).",
    rule: `Any working set without RIR; fewer than ${T.gaps.weighInsPer7} of 7 days weighed; fewer than ${T.gaps.nightsPer7} of 7 nights tracked (both scaled when fewer than 7 days have passed since day one); a scheduled training day with no session.`,
    action: "Fix the gap (how and when).", source: "Owner's rule." },
};
