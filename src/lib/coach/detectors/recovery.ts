/** Sleep and recovery detectors (nights since day one; resting HR may use an earlier baseline, low confidence). */
import { bedtimeMinutes, bedtimeTargetMin } from "../../sleep";
import { addDays } from "../../time";
import { T } from "./config";
import type { Detector, DetectorInput, Flag } from "./types";
import { between, ev, flag, fmtD, mean, nextSessionDue, r1, sessionAfterToday, stdev } from "./util";

const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const clock = (min: number) => { const m = Math.round(min) % (24 * 60); return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`; };

function sleepRun(i: DetectorInput) {
  const flags: Flag[] = [];
  const nights = between(i.nights, addDays(i.through, -7), i.through).filter((n) => n.day >= i.dayOne);
  if (nights.length < T.sleep.minNights) return { flags };
  const avg = mean(nights.map((n) => Number(n.total_sleep_hr)))!;
  const from = nights[0].day, to = nights.at(-1)!.day;
  // A target that can't be a bedtime (12:00 noon typed for midnight) is ignored, never compared.
  const bedTarget = (i.goals.bedtime_target ?? "23:00").slice(0, 5);
  const tgtMin = bedtimeTargetMin(bedTarget);
  const beds = nights.filter((n) => n.sleep_start).map((n) => bedtimeMinutes(n.sleep_start as string));
  const bedMed = beds.length ? median(beds) : null;
  const conf = nights.length >= 6 ? "high" : nights.length >= 4 ? "medium" : "low";
  if (avg < T.sleep.avg7MinHr) {
    flags.push(flag(i, {
      key: "sleep:short", detector: "sleep", area: "sleep", severity: "medium", confidence: conf,
      // 7.4976 h rounds to 7.5 (and to 7.50) and would read "7.5 h (under 7.5 h)": when it rounds to the line, cut it at two decimals (7.49).
      title: `Sleep averaged ${r1(avg) >= T.sleep.avg7MinHr ? (Math.floor(avg * 100) / 100).toFixed(2) : r1(avg)} h over ${nights.length} nights (under ${T.sleep.avg7MinHr} h)`,
      evidence: ev([{ label: "Sleep 7-day avg", value: r1(avg), unit: "h", baseline: i.goals.sleep_target_hr }, ...(bedMed !== null ? [{ label: "Median bedtime", value: clock(bedMed), baseline: tgtMin !== null ? bedTarget : null }] : [])], nights.length, from, to),
      action: `In bed by ${tgtMin !== null ? bedTarget : "your usual bedtime"} for the next 3 nights, starting tonight; protect the night before the ${sessionAfterToday(i)}.`,
      due: fmtD(addDays(i.today, 2)), auto_apply: false, impact: 0.6, magnitude: r1(T.sleep.avg7MinHr - avg),
    }));
  }
  if (bedMed !== null && tgtMin !== null && bedMed - tgtMin > T.sleep.bedtimeLateMin) {
    flags.push(flag(i, {
      key: "sleep:late", detector: "sleep", area: "sleep", severity: avg < T.sleep.avg7MinHr ? "medium" : "low", confidence: conf,
      title: `Bedtime ${clock(bedMed)} median, ${Math.round(bedMed - tgtMin)} min past your ${bedTarget} target`,
      evidence: ev([{ label: "Median bedtime", value: clock(bedMed), baseline: bedTarget }, { label: "Sleep 7-day avg", value: r1(avg), unit: "h" }], beds.length, from, to),
      action: `Lights out by ${bedTarget} tonight and the next 2 nights: set a phone alarm for ${clock(tgtMin - 30)} to start winding down.`,
      due: fmtD(addDays(i.today, 2)), auto_apply: false, impact: 0.5, magnitude: Math.round(bedMed - tgtMin),
    }));
  }
  return { flags };
}

function rhrRun(i: DetectorInput) {
  const days = [...i.rhr].filter((r) => r.day <= i.through).sort((a, b) => (a.day < b.day ? -1 : 1));
  // Consecutive calendar days ending at the latest reading, each above its own 28-day baseline + 1 SD.
  let run = 0, lowConf = false; const hits: { day: string; value: number; z: number }[] = [];
  for (let k = days.length - 1; k >= 0; k--) {
    const d = days[k];
    if (hits.length && addDays(d.day, 1) !== hits[hits.length - 1].day) break;
    const base = between(days, addDays(d.day, -T.rhr.baselineDays - 1), addDays(d.day, -1)).map((r) => r.value);
    const m = mean(base), s = stdev(base);
    if (m === null || !s || base.length < 10 || d.value <= m + T.rhr.sd * s) break;
    if (between(days, addDays(d.day, -T.rhr.baselineDays - 1), addDays(d.day, -1)).some((r) => r.day < i.dayOne)) lowConf = true;
    hits.push({ day: d.day, value: d.value, z: (d.value - m) / s }); run++;
  }
  if (run < T.rhr.consecutiveDays || hits[0].day < addDays(i.through, -1)) return { flags: [] };
  const ordered = [...hits].reverse();
  return { flags: [flag(i, {
    key: "rhr_high", detector: "rhr", area: "recovery", severity: "medium", confidence: lowConf ? "low" : "medium",
    title: `Resting HR above your baseline ${run} days running (latest ${Math.round(hits[0].value)} bpm)`,
    evidence: ev(ordered.map((h) => ({ label: h.day, value: Math.round(h.value), unit: "bpm", baseline: `+${r1(h.z)} SD` })), run, ordered[0].day, ordered.at(-1)!.day,
      lowConf ? "Baseline includes pre-day-one readings (low confidence)." : undefined),
    action: `Recovery risk for the ${nextSessionDue(i)}: keep the planned loads, go by RIR, no PR attempts. If it's still up in 2 days, take an extra rest day.`,
    due: nextSessionDue(i), auto_apply: false, impact: 0.6, magnitude: run,
  })] };
}

export const sleep: Detector = {
  key: "sleep", area: "sleep", file: "src/lib/coach/detectors/recovery.ts", run: sleepRun,
  doc: { looks: "Nights since day one in the last 7 days (needs 3+).", rule: `Average under ${T.sleep.avg7MinHr} h, or median bedtime more than ${T.sleep.bedtimeLateMin} min past the bedtime target (default 23:00).`,
    action: "Bedtime for the next 3 nights, tied to the next session.", source: "Owner's rule." },
};
export const rhr: Detector = {
  key: "rhr", area: "recovery", file: "src/lib/coach/detectors/recovery.ts", run: rhrRun,
  doc: { looks: "Daily resting HR; each day's own prior 28-day baseline (10+ readings).", rule: `Above baseline + ${T.rhr.sd} SD on ${T.rhr.consecutiveDays}+ consecutive days ending yesterday or the day before. A baseline using pre-day-one readings is labelled low confidence.`,
    action: "Recovery risk for the next session: keep loads, go by RIR, no PRs; extra rest day if it persists.", source: "Owner's rule." },
};
