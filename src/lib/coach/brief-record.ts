/**
 * What the last note said (ADR-090), for the brief's "said once" rule: the newest brief stored with a past run
 * (`analyses.output.brief`, within BRIEF_MEMORY_DAYS). On the first run with a brief none is stored yet, so yesterday's
 * brief is rebuilt from the data as it stood then: without it the first note would repeat every data fix and
 * open flag the old notes already said. Pure apart from the coach build; never throws (null: everything is new).
 */
import { buildCoach } from ".";
import { composeBrief, priorBrief, type BriefCoach, type BriefRecord } from "./brief";
import { rawAsOf } from "./replay";
import type { CoachRaw } from "./types";
import { addDays } from "../time";

export function lastBrief(raw: CoachRaw, through: string): BriefRecord | null {
  const stored = priorBrief(raw.tryOutputs ?? [], through);
  if (stored) return stored;
  // A stored brief anywhere in the outputs means briefs are running and this is a gap: everything is new.
  if ((raw.tryOutputs ?? []).some((o) => !!(o as { brief?: unknown } | null)?.brief)) return null;
  try {
    const y = addDays(through, -1);
    return composeBrief(buildCoach(rawAsOf(raw, y)) as unknown as BriefCoach, y, null).record;
  } catch (e) {
    console.error("brief: yesterday's brief could not be rebuilt", e instanceof Error ? e.message : String(e));
    return null;
  }
}
