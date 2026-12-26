import type { Db } from "../db";
import { addDays, localHour, localToday } from "../time";

/**
 * Should the morning analysis run now? The phone can only export Health data once it's unlocked
 * (iOS locks Health data while the phone is locked), so yesterday's file lands after the owner
 * wakes (8-11:30 AM). The analysis task fires hourly through the morning and asks this first.
 */
export const LAST_CALL_HOUR = 12; // the noon run coaches even without the file

/** Does any of these analysis rows hold a coach run? (A plain analysis has no `output.coach`.) */
export const hasCoachRun = (rows: { output?: unknown }[] | null | undefined) =>
  (rows ?? []).some((r) => typeof r.output === "object" && r.output !== null && "coach" in r.output && (r.output as { coach?: unknown }).coach != null);

export interface HealthFileRow { name: string; status: string; modified_time: string }

export interface Readiness {
  through_date: string;
  ready: boolean;
  reason: string;
  health_file: { name: string; modified_time: string; complete: boolean } | null;
  already_coached: boolean;
}

/**
 * Pure. A health file is complete only if it was written after its day ended (US Eastern): a file
 * for yesterday exported yesterday morning holds half a day. Order: already coached > complete
 * file > last call > wait.
 */
export function decideReady(through: string, files: HealthFileRow[], coached: boolean, hour: number): Readiness {
  const name = `HealthAutoExport-${through}.json`;
  const latest = files.filter((f) => f.name === name && f.status === "ingested")
    .sort((a, b) => (a.modified_time < b.modified_time ? 1 : -1))[0];
  const complete = !!latest && localToday(new Date(latest.modified_time)) > through;
  const health_file = latest ? { name, modified_time: latest.modified_time, complete } : null;
  const base = { through_date: through, health_file, already_coached: coached };
  if (coached) return { ...base, ready: false, reason: `Already coached ${through}.` };
  if (complete) return { ...base, ready: true, reason: `${name} is in.` };
  if (hour >= LAST_CALL_HOUR) return { ...base, ready: true, reason: `Last run of the morning: coach without a complete ${name}; say it's missing.` };
  return { ...base, ready: false, reason: `Waiting for a complete ${name} (the phone exports it once it's unlocked).` };
}

export async function loadReadiness(db: Db, now: Date = new Date()): Promise<Readiness> {
  const through = addDays(localToday(now), -1);
  const [files, analyses] = await Promise.all([
    db.from("raw_files").select("name, status, modified_time").eq("kind", "health").eq("name", `HealthAutoExport-${through}.json`),
    db.from("analyses").select("id, output").eq("through_date", through),
  ]);
  if (files.error) throw new Error(files.error.message);
  if (analyses.error) throw new Error(analyses.error.message);
  return decideReady(through, (files.data ?? []) as HealthFileRow[], hasCoachRun(analyses.data), localHour(now));
}

/**
 * The coach's Step 0 gate with no wait for the 15-minute ingest tick (ADR-030). When the gate says
 * "not yet" only because yesterday's complete file isn't ingested, ingest now (the file may already
 * be in Drive) and decide again. `ingest` is injected (the route passes `runIngest`); it is safe to
 * run any number of times, including beside the scheduled ingest. A failed ingest never blocks the
 * answer: the gate falls back to what is stored and says why.
 */
export async function loadReadinessFresh(
  db: Db,
  ingest: () => Promise<unknown>,
  now: Date = new Date(),
): Promise<Readiness & { ingested_now?: boolean; ingest_error?: string }> {
  const first = await loadReadiness(db, now);
  if (first.ready || first.already_coached) return first;
  try {
    await ingest();
  } catch (err) {
    return { ...first, ingest_error: err instanceof Error ? err.message : String(err) };
  }
  return { ...(await loadReadiness(db, now)), ingested_now: true };
}
