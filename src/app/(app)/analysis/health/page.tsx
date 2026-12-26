import Link from "next/link";
import { TrendChart } from "@/components/charts";
import { Card, PageHeader, Stat } from "@/components/ui";
import { SectionTabs } from "@/components/section-tabs";
import { hoursToHm } from "@/lib/format";
import { countedValues, dayStatuses, fillSeries, metricsSeries } from "@/lib/queries/series";
import { failedReads } from "@/lib/queries/read";
import { mean } from "@/lib/stats";
import { requireOwner } from "@/lib/supabase/server";
import { addDays, eachDay, localToday } from "@/lib/time";
import type { SeriesPoint } from "@/lib/types";

const RANGES = [30, 90, 365] as const;
const METRICS = ["protein", "carbohydrates", "total_fat", "step_count", "weight_body_mass", "resting_heart_rate"] as const;
const NUTRITION = new Set(["protein", "carbohydrates", "total_fat"]);
const avg7 = (pts: SeriesPoint[], to: string) => mean(countedValues(pts.filter((p) => p.day > addDays(to, -7))));
const r0 = (v: number | null) => (v === null ? "—" : Math.round(v).toLocaleString("en-US"));

/**
 * Analytics → Health (the owner, 2026-12-19, ADR-098): sleep, macros, steps, weight and resting HR, each with its
 * 7-day average against its target where Settings has one. Food counts only on fully logged days.
 */
export default async function HealthPage({ searchParams }: PageProps<"/analysis/health">) {
  const sp = await searchParams;
  const days = RANGES.find((r) => String(r) === sp.days) ?? 90;
  const { supabase } = await requireOwner();
  const to = addDays(localToday(), -1);
  const from = addDays(to, -(days - 1));
  const [series, statuses, nightsRead, goalsRead] = await Promise.all([
    metricsSeries(supabase, METRICS, from, to), dayStatuses(supabase, from, to),
    // A night belongs to the day you woke: today's night is in once the phone's morning file lands.
    supabase.from("sleep_sessions").select("day, total_sleep_hr").gte("day", from).lte("day", localToday()).order("day"),
    supabase.from("coach_goals").select("sleep_target_hr, steps_target, protein_target_g, carbs_target_g, fat_target_g").maybeSingle(),
  ]);
  failedReads("health page", { nights: nightsRead, goals: goalsRead });
  const g = goalsRead.data;
  const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  const pts = (m: (typeof METRICS)[number]) => fillSeries(from, to, series.get(m) ?? [], statuses, NUTRITION.has(m));
  const nightBy = new Map((nightsRead.data ?? []).map((n) => [n.day, n.total_sleep_hr === null ? null : Number(n.total_sleep_hr)]));
  const sleep = eachDay(from, localToday()).map((d) => ({ day: d, value: nightBy.get(d) ?? null }));
  const sleep7 = mean(sleep.slice(-7).map((p) => p.value).filter((v): v is number => v !== null));
  const P = pts("protein"), C = pts("carbohydrates"), F = pts("total_fat"), S = pts("step_count"), W = pts("weight_body_mass"), H = pts("resting_heart_rate");
  // Lines join the days that have a value (a weigh-in every few days reads as one line, not dashes).
  const measured = <T extends { value: number | null }>(xs: T[]) => xs.filter((p) => p.value !== null);
  const target = (t: number | null, unit: string) => (t ? `target ${r0(t)}${unit}` : undefined);

  return (
    <main className="mx-auto flex w-full max-w-4xl flex-col gap-4">
      <PageHeader eyebrow="Analytics" title="Health" subtitle="7-day averages up top; food counts only on fully logged days." tabs={<SectionTabs current="/analysis/health" />} />
      <nav className="flex flex-wrap gap-2" aria-label="Range">
        {RANGES.map((r) => <Link key={r} href={`/analysis/health?days=${r}`} className={`chip ${r === days ? "chip-accent" : ""}`} aria-current={r === days ? "page" : undefined}>{r === 365 ? "1 year" : `${r} days`}</Link>)}
      </nav>
      <div className="grid grid-cols-2 gap-x-6 gap-y-5 md:grid-cols-3">
        <Stat label="Sleep" value={hoursToHm(sleep7)} sub={target(num(g?.sleep_target_hr), " h")} />
        <Stat label="Protein" value={r0(avg7(P, to))} unit="g" sub={target(num(g?.protein_target_g), " g")} />
        <Stat label="Carbs" value={r0(avg7(C, to))} unit="g" sub={target(num(g?.carbs_target_g), " g")} />
        <Stat label="Fat" value={r0(avg7(F, to))} unit="g" sub={target(num(g?.fat_target_g), " g")} />
        <Stat label="Steps" value={r0(avg7(S, to))} sub={target(num(g?.steps_target), "")} />
        <Stat label="Resting HR" value={r0(avg7(H, to))} unit="bpm" />
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Sleep"><TrendChart data={measured(sleep)} unit="h" digits={1} target={num(g?.sleep_target_hr)} height={220} /></Card>
        <Card title="Protein"><TrendChart data={P} unit="g" digits={0} kind="bar" target={num(g?.protein_target_g)} height={220} /></Card>
        <Card title="Carbs"><TrendChart data={C} unit="g" digits={0} kind="bar" target={num(g?.carbs_target_g)} height={220} /></Card>
        <Card title="Fat"><TrendChart data={F} unit="g" digits={0} kind="bar" target={num(g?.fat_target_g)} height={220} /></Card>
        <Card title="Steps"><TrendChart data={S} digits={0} kind="bar" target={num(g?.steps_target)} height={220} /></Card>
        <Card title="Weight"><TrendChart data={measured(W)} unit="lb" digits={1} height={220} /></Card>
        <Card title="Resting HR"><TrendChart data={measured(H)} unit="bpm" digits={0} height={220} /></Card>
      </div>
    </main>
  );
}
