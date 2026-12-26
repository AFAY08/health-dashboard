import "server-only";
import { cache } from "react";
import type { Db } from "../db";
import { fmtDateTime } from "../format";
import { addDays, localHour, localToday } from "../time";
import { vaultSyncStale } from "../vault/sync-status";
import { pageAll } from "../coach/load";
import { failedReads } from "./read";
import { hasCoachRun } from "../analysis/ready";

/**
 * The phone syncs when you wake and unlock it (8-11:30 AM); ingest polls until 12:45 and the coach's last
 * call is noon (ADR-018). So before 1 PM a missing file is just "not yet"; from 1 PM the day is lost.
 */
export const MISSING_FILE_ALERT_HOUR = 13;
const STALE_DATA_MS = 36 * 3600 * 1000;

/** Banners for Today: missing or stale health data, quarantined files, an Obsidian sync that stopped. */
export interface Alert { text: string; href: string }

/** The day-level alerts, pure. Missing file or missing note only after the last coach call has passed. */
export function dayAlerts(a: { yesterday: string; hasFile: boolean; hasNote: boolean; hour: number }): string[] {
  if (a.hour < MISSING_FILE_ALERT_HOUR) return [];
  if (!a.hasFile) return [`No health file for ${a.yesterday} arrived by noon, so the coach skipped it. Check Health Auto Export on your phone; a later file won't be coached.`];
  if (!a.hasNote) return [`The health file for ${a.yesterday} arrived but the coach hasn't written its note, and its last run (12:50) has passed: that day won't be coached. Check the "Daily health analysis" scheduled task.`];
  return [];
}

export async function pipelineAlerts(db: Db): Promise<Alert[]> {
  const yesterday = addDays(localToday(), -1);
  const [yRead, lastRead, quarRead, keysRead, noteRead] = await Promise.all([
    db.from("day_coverage").select("day").eq("day", yesterday).maybeSingle(),
    db.from("day_coverage").select("updated_at").order("updated_at", { ascending: false }).limit(1).maybeSingle(),
    db.from("raw_files").select("id", { count: "exact", head: true }).eq("status", "quarantined"),
    db.from("vault_keys").select("created_at, last_used_at, revoked_at"),
    // "Coached" has one definition (hasCoachRun): a row without the coach's output (a failed run) is no note.
    db.from("analyses").select("id, output").eq("through_date", yesterday),
  ]);
  // A failed read is not "no file" or "nothing ingested": say the check couldn't run instead of a false alarm.
  const failed = failedReads("pipeline alerts", { yesterday: yRead, last: lastRead, quarantined: quarRead, keys: keysRead, note: noteRead });
  const alerts: string[] = [];
  if (!failed.includes("yesterday") && !failed.includes("note")) {
    alerts.push(...dayAlerts({ yesterday, hasFile: !!yRead.data, hasNote: hasCoachRun(noteRead.data as { output?: unknown }[] | null), hour: localHour() }));
  }
  const last = lastRead.data;
  if (last?.updated_at && Date.now() - new Date(last.updated_at).getTime() > STALE_DATA_MS) {
    alerts.push("No new health data in over 36 hours. Check the Health Auto Export automation on your phone.");
  }
  if (!last && !failed.includes("last")) alerts.push("No health data has been ingested yet.");
  if (quarRead.count) alerts.push(`${quarRead.count} file(s) quarantined. See Pipeline.`);
  if (failed.some((f) => f !== "keys")) alerts.push("Couldn't check the data pipeline just now (a read failed). Reload to try again.");
  const out: Alert[] = alerts.map((text) => ({ text, href: "/settings/system" }));
  const vault = keysRead.error ? null : vaultSyncStale(keysRead.data ?? [], Date.now());
  if (vault) out.push({ href: "/settings/obsidian",
    text: `Obsidian ${vault.never ? "hasn't synced since setup" : "hasn't synced"} (${fmtDateTime(vault.since)}). On your PC, run the "Coach vault sync" task or redo Settings → Obsidian.` });
  return out;
}

/** One-line sync status for the sidebar. Cached per request. */
export const pipelineHealth = cache(async (db: Db) => {
  const [{ data: lastRun }, { count: problems }] = await Promise.all([
    db.from("ingest_runs").select("started_at, error").order("started_at", { ascending: false }).limit(1).maybeSingle(),
    db.from("raw_files").select("id", { count: "exact", head: true }).in("status", ["quarantined", "failed"]),
  ]);
  return {
    ok: !problems && !lastRun?.error,
    label: problems ? `${problems} file(s) need attention`
      : lastRun ? `Synced ${fmtDateTime(lastRun.started_at)}` : "Not synced yet",
  };
});

export const FILE_KINDS = ["health", "session", "program"] as const;
export const FILE_STATUSES = ["ingested", "superseded", "pending", "failed", "quarantined"] as const;

/** Everything the Pipeline page shows. */
export async function pipelineOverview(db: Db) {
  const [runsRead, problemsRead, countsRead, lastRead] = await Promise.all([
    db.from("ingest_runs").select("*").order("started_at", { ascending: false }).limit(15),
    db.from("raw_files").select("id, name, kind, status, attempts, error, modified_time, warnings")
      .in("status", ["quarantined", "failed", "pending", "processing"]).order("modified_time", { ascending: false }).limit(50),
    // Every file ever ingested (about 3 a day): paged, or the counts stop at PostgREST's 1,000 rows.
    pageAll<{ kind: string; status: string }>((a, b) => db.from("raw_files").select("kind, status").order("id").range(a, b)),
    db.from("analyses").select("through_date, created_at").order("created_at", { ascending: false }).limit(1).maybeSingle(),
  ]);
  failedReads("pipeline overview", { runs: runsRead, problems: problemsRead, counts: countsRead, lastAnalysis: lastRead });
  const runs = runsRead.data, problems = problemsRead.data, counts = countsRead.data, lastAnalysis = lastRead.data;
  const tally = new Map<string, number>();
  for (const r of counts ?? []) tally.set(`${r.kind}:${r.status}`, (tally.get(`${r.kind}:${r.status}`) ?? 0) + 1);
  const ingested = [...tally.entries()].filter(([k]) => k.endsWith(":ingested")).reduce((a, [, v]) => a + v, 0);
  const needAttention = (problems ?? []).filter((p) => p.status === "quarantined" || p.status === "failed").length;
  return {
    runs: runs ?? [], problems: problems ?? [], lastAnalysis,
    count: (kind: string, status: string) => tally.get(`${kind}:${status}`) ?? 0,
    ingested, needAttention,
  };
}
