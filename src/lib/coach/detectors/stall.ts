/**
 * Stall. Uses v7's own stall cards (Part 8 STALL: 3 consecutive comparable exposures without
 * beating the previous best; Part 5 checklist decides what it means). One change is proposed,
 * from the step where the checklist stopped. Steps that say "don't act" go to Watching.
 */
import { T } from "./config";
import type { Detector, DetectorInput, Flag, WatchItem } from "./types";
import { ev, flag, nextSessionDue } from "./util";

function run(i: DetectorInput) {
  const flags: Flag[] = [], watching: WatchItem[] = [];
  for (const c of i.stallCards) {
    const lift = i.lifts.get(c.exercise);
    const n = lift?.exposures.filter((e) => !e.flag).length ?? 0;
    if (n <= T.calibrationExposures) continue;                       // calibration: never on the first 2 exposures
    const p = i.program.find((x) => x.exercise === c.exercise && x.day_name === c.day_name);
    const last = lift?.lastComparable;
    const evidence = ev([
      { label: "Exposures without a new best", value: c.exposures },
      { label: "v7 checklist stopped at", value: `step ${c.stopped_at}: ${c.step}` },
      ...(last ? [{ label: "Last top sets", value: `${last.topWeight} × ${last.repsAtTop.join("/")} (${last.day})` }] : []),
    ], c.exposures, lift?.exposures.at(-c.exposures)?.day ?? null, last?.day ?? null, c.provisional ? "Provisional: the limiter isn't confirmed." : undefined);
    const base = { detector: "stall", area: "training" as const, confidence: (c.provisional || c.rest_unchecked ? "low" : "medium") as "low" | "medium", auto_apply: false, magnitude: c.exposures };
    const due = nextSessionDue(i, c.day_name);
    if (c.stopped_at === 1 || c.stopped_at === 3 || c.stopped_at === 4) {
      // 1 time off: log it and wait; 3 global: handled by the fatigue detector; 4 another movement progressing: don't act.
      watching.push({ key: `stall:${c.exercise}`, detector: "stall", metric: `e1rm:${c.exercise}`, text: `${c.exercise} stalled; v7 step ${c.stopped_at} says don't change it (${c.step}).`, evidence });
      continue;
    }
    if (c.stopped_at === 2) {
      flags.push(flag(i, { ...base, key: `stall:${c.exercise}`, severity: "low", impact: 0.3,
        title: `${c.exercise}: stalled, but conditions changed`, evidence,
        action: `Start a new baseline at ${due.replace(/^next /, "the next ")}: keep order, setup, range and rest fixed from here.`, due }));
      continue;
    }
    if (c.stopped_at === 5) {
      flags.push(flag(i, { ...base, key: `stall:${c.exercise}`, severity: "medium", impact: 0.6,
        title: `${c.exercise}: stalled and its action isn't covered`, evidence,
        action: "Add coverage for the action before touching volume (see Proposed changes).", due }));
      continue;
    }
    // Step 6: MRV. Remove a set; if this lift already lost a set and stalled again, propose a swap.
    // The cut needs time to show: until the lift has had a few comparable exposures since it was
    // accepted, the old stall count says nothing about the new volume (v7: three is a signal).
    const cut = i.history.changes
      .filter((h) => h.kind === "remove_set" && h.key === `remove_set:${c.exercise}` && (h.status === "accepted" || h.status === "auto_applied") && h.applied_on)
      .sort((a, b) => (a.applied_on! < b.applied_on! ? 1 : -1))[0];
    if (cut) {
      const since = (lift?.exposures ?? []).filter((e) => !e.flag && e.day > cut.applied_on!).length;
      if (since < T.stall.exposuresAfterChange) {
        watching.push({ key: `stall:${c.exercise}`, detector: "stall", metric: `e1rm:${c.exercise}`,
          text: `${c.exercise} still stalled, but a set came off on ${cut.applied_on}: waiting for ${T.stall.exposuresAfterChange} sessions on the new volume (${since} so far).`, evidence });
        continue;
      }
    }
    const cutBefore = !!cut;
    const sets = p?.sets ?? null;
    const proposal = cutBefore
      ? { key: `swap:${c.exercise}`, kind: "swap", size: "big" as const, title: `Swap ${c.exercise} for another movement with the same action`,
          detail: "It stalled again after a set came off. Derivation (v7 doesn't cover repeat stalls): keep the action, change the movement (Parts 1-2), and start a new baseline.",
          metric: `e1rm:${c.exercise}`, direction: "up" as const, baseline: last?.e1rm ?? null }
      : { key: `remove_set:${c.exercise}`, kind: "remove_set", size: "big" as const,
          title: `Remove 1 working set from ${c.exercise}${sets ? ` (${sets} → ${sets - 1})` : ""}`,
          detail: "v7 Part 5 step 6: covered, comparable, local, no time off, nothing else for the muscle progressing. Check the bodyweight trend first (step 6 caveat).",
          metric: `e1rm:${c.exercise}`, direction: "up" as const, baseline: last?.e1rm ?? null };
    flags.push(flag(i, { ...base, key: `stall:${c.exercise}`, severity: "medium", impact: 0.7,
      title: `${c.exercise}: stalled for ${c.exposures} exposures (v7: MRV)`, evidence,
      action: `${proposal.title}. Accept or reject it in the check-in.`, due, proposal }));
  }
  return { flags, watching };
}

export const stall: Detector = {
  key: "stall", area: "training", file: "src/lib/coach/detectors/stall.ts", run,
  doc: {
    looks: "v7_stall_cards (SQL): lifts with 3 consecutive comparable exposures that don't beat the previous best, run through the Part 5 checklist.",
    rule: `Skipped on a lift's first ${T.calibrationExposures} exposures since day one, and for ${T.stall.exposuresAfterChange} exposures after a removed set is accepted (it needs time to show). Step 1 (time off), 3 (global) and 4 (another movement progressing) mean don't act: logged to Watching. Step 2: new baseline. Step 5: add coverage. Step 6 (MRV): propose removing one set; if that already happened and it stalls again, propose a swap (derivation).`,
    action: "One proposed change (big: accept/reject).",
    source: "Training Philosophy v7 Part 5 and Part 8 STALL. v7 says 'one flat session is noise, two is probably noise, three is a signal', so the stall count is 3, not 2.",
  },
};
