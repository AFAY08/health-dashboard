import "server-only";
import type { Db } from "../db";
import { eachDay } from "../time";
import type { DayStatus, DayStatusRow, SeriesPoint } from "../types";
import { failedReads } from "./read";

export interface MetricRow { day: string; value: number; is_outlier?: boolean }

export async function dayStatuses(db: Db, from: string, to: string) {
  const r = await db.from("day_status").select("*").gte("day", from).lte("day", to).order("day");
  failedReads("dayStatuses", { day_status: r });
  return (r.data ?? []) as DayStatusRow[];
}

/** Several metrics in one query, grouped by metric. */
export async function metricsSeries(db: Db, metrics: readonly string[], from: string, to: string) {
  const r = await db
    .from("daily_metrics")
    .select("metric, day, value, is_outlier")
    .in("metric", metrics as string[])
    .gte("day", from)
    .lte("day", to)
    .order("day");
  failedReads("metricsSeries", { daily_metrics: r });
  const out = new Map<string, MetricRow[]>(metrics.map((m) => [m, []]));
  for (const x of (r.data ?? []) as (MetricRow & { metric: string })[]) {
    out.get(x.metric)?.push({ day: x.day, value: x.value, is_outlier: x.is_outlier });
  }
  return out;
}

/** Every day in [from, to] with its value or null. Outliers are null; nutrition is null on non-complete days. */
export function fillSeries(
  from: string,
  to: string,
  rows: MetricRow[],
  statuses: DayStatusRow[],
  isNutrition: boolean,
): SeriesPoint[] {
  const byDay = new Map(rows.map((r) => [r.day, r]));
  const status = new Map(statuses.map((s) => [s.day, s.status]));
  return eachDay(from, to).map((d) => {
    const st: DayStatus = status.get(d) ?? "no_data";
    const r = byDay.get(d);
    const counted = r && !r.is_outlier && (!isNutrition || st === "complete");
    return { day: d, value: counted ? Number(r.value) : null, status: st };
  });
}

/** Values of the counted points only. */
export const countedValues = (series: SeriesPoint[]) =>
  series.filter((p): p is SeriesPoint & { value: number } => p.value !== null).map((p) => p.value);
