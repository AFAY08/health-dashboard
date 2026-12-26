/**
 * Building blocks for one day: used by the Overview (yesterday) and /day/[date].
 * Data comes from loadDay() in lib/queries/day.ts; which metrics appear is decided by lib/metrics.ts.
 */
import { AutoSubmitSelect } from "@/components/auto-select";
import Link from "next/link";
import { ChevronLeft, ChevronRight, Plus } from "lucide-react";
import { setOverride } from "@/app/(app)/actions";
import { Sparkline, StageBar, type Point } from "@/components/charts";
import { FlagChip, FlagForm, FlagList } from "@/components/quality";
import { Card, CardLink, Delta, Empty, PageHeader, StatusChip } from "@/components/ui";
import { SectionTabs } from "@/components/section-tabs";
import { gymLabel, isGym } from "@/lib/gym-units";
import { fmtDayLong, fmtDayShort, fmtDuration, fmtNum, fmtTime, hoursToHm } from "@/lib/format";
import { isNutritionMetric, OVERVIEW_GROUPS, type MetricDef } from "@/lib/metrics";
import { type DayData, loadDay, SPARK_DAYS } from "@/lib/queries/day";
import { mean } from "@/lib/stats";
import { addDays, localHour, localToday } from "@/lib/time";
import type { Db } from "@/lib/db";

function greeting(hour: number) {
  return hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
}

export function DayHeader({ d, mode }: { d: DayData; mode: "overview" | "day" }) {
  const today = localToday();
  const past = d.day < today;
  if (mode === "overview") {
    return (
      <PageHeader
        eyebrow="Today"
        title={<><span className="font-light text-ink-2">{greeting(localHour())},</span> here&apos;s yesterday</>}
        subtitle={<span className="flex flex-wrap items-center gap-2"><span className="font-semibold text-ink">{fmtDayLong(d.day)}</span><StatusChip status={d.status} overridden={d.overridden} />
          <Link href={`/day/${d.day}`} className="text-xs font-semibold text-[var(--accent-ink)] hover:underline">Day details, status &amp; flags →</Link></span>}
      />
    );
  }
  return (
    <header className="flex flex-col gap-5">
    <div className="flex flex-wrap items-end justify-between gap-4">
      <div>
        <div className="eyebrow">Data · {d.day === today ? "Today so far" : "Day"}</div>
        <h1 className="mt-1 text-[26px] font-bold tracking-tight md:text-[32px]">{fmtDayLong(d.day)}</h1>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Link className="btn !p-1.5" href={`/day/${addDays(d.day, -1)}`} aria-label="Previous day"><ChevronLeft className="h-4 w-4" /></Link>
          {past ? <Link className="btn !p-1.5" href={`/day/${addDays(d.day, 1)}`} aria-label="Next day"><ChevronRight className="h-4 w-4" /></Link> : null}
          <StatusChip status={d.status} overridden={d.overridden} />
        </div>
      </div>
      {past && d.hasStatus ? <OverrideForm d={d} /> : null}
    </div>
    <div className="border-b border-line"><SectionTabs current="/analysis/days" /></div>
    </header>
  );
}

/** Manual complete/incomplete override (decides whether the day's food counts). */
function OverrideForm({ d }: { d: DayData }) {
  return (
    <form action={setOverride} className="flex items-center gap-2 text-sm">
      <input type="hidden" name="day" value={d.day} />
      <label htmlFor="ovr" className="text-ink-2">Day status</label>
      <AutoSubmitSelect key={`${d.day}:${d.overridden ? d.status : "auto"}`} id="ovr" name="status" defaultValue={d.overridden ? d.status : "auto"} className="input">
        <option value="auto">Automatic</option>
        <option value="complete">Complete</option>
        <option value="incomplete">Incomplete</option>
      </AutoSubmitSelect>
    </form>
  );
}

/** Value, delta vs the 28-day average, and sparkline for one metric on one day. */
function metricView(def: MetricDef, d: DayData) {
  const notCounted = isNutritionMetric(def.metric) && d.status !== "complete";
  const dayRow = d.metrics.find((m) => m.day === d.day && m.metric === def.metric);
  const carried = !dayRow && def.carryForward
    ? d.metrics.filter((m) => m.metric === def.metric).sort((a, b) => (a.day < b.day ? 1 : -1))[0] : undefined;
  const row = dayRow ?? carried;
  const before = d.counted.filter((c) => c.metric === def.metric && c.day < d.day).map((c) => Number(c.value));
  const avg = mean(before);
  const value = row ? Number(row.value) : null;
  // "vs avg" needs an average of at least AVG_MIN_DAYS days (refine 2, Part 1: no comparison against one day).
  const delta = value !== null && avg !== null && !notCounted && dayRow && before.length >= AVG_MIN_DAYS ? value - avg : null;
  const good = delta === null || def.better === "none" ? null : def.better === "up" ? delta > 0 : delta < 0;
  const spark: Point[] = [];
  for (let i = SPARK_DAYS - 1; i >= 0; i--) {
    const day = addDays(d.day, -i);
    const c = d.counted.find((x) => x.day === day && x.metric === def.metric);
    spark.push({ day, value: c ? Number(c.value) : null });
  }
  const note = notCounted && value !== null ? "Not counted: day incomplete"
    : carried ? `Last weighed ${fmtDayShort(carried.day)}`
    : row?.is_outlier ? "Outlier, excluded" : null;
  return { value, delta, good, spark, note, notCounted, n: before.length };
}
const AVG_MIN_DAYS = 7;

function MetricRow({ def, d }: { def: MetricDef; d: DayData }) {
  const { value, delta, good, spark, note, notCounted, n } = metricView(def, d);
  const shown = value === null ? "—" : def.hours ? hoursToHm(value) : fmtNum(value, def.digits);
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="kpi-label">{def.label}</span>
      <div className={`kpi-value !text-[26px] ${notCounted ? "text-ink-3" : ""}`}>
        {shown}{value !== null && def.unit ? <span className="ml-1 text-sm font-semibold text-ink-3">{def.unit}</span> : null}
      </div>
      <div className="min-h-[18px]">
        {delta !== null ? (
          <Delta value={delta} good={good} title="Compared with the 28-day average">
            {delta >= 0 ? "+" : "−"}{def.hours ? fmtDuration(Math.abs(delta)) : fmtNum(Math.abs(delta), def.digits)} vs {n}-day avg
          </Delta>
        ) : null}
      </div>
      <div className="text-[11px] text-ink-3">{note}</div>
      <Sparkline data={spark} unit={def.unit} digits={def.digits} />
    </div>
  );
}

/** Yesterday's key figures, one column per group (Recovery, Activity, Nutrition, Body & vitals). */
export function MetricGroups({ d }: { d: DayData }) {
  return (
    <section className="card grid grid-cols-1 gap-x-8 gap-y-7 sm:grid-cols-2 xl:grid-cols-4 xl:divide-x xl:divide-[var(--border)]" aria-label="Metrics">
      {OVERVIEW_GROUPS.map((g) => (
        <div key={g.title} className="flex flex-col gap-4 xl:pl-8 xl:first:pl-0">
          <div className="eyebrow">{g.title}</div>
          <div className="grid grid-cols-2 gap-x-5 gap-y-6 xl:grid-cols-1">
            {g.metrics.map((m) => <MetricRow key={m.metric} def={m} d={d} />)}
          </div>
        </div>
      ))}
    </section>
  );
}

/** `feature` = the blue/purple summary card (Overview); the stage bar sits on a dark inset so its validated colors keep their contrast. */
export function SleepCard({ d, feature = false }: { d: DayData; feature?: boolean }) {
  const s = d.sleep;
  const avg = mean(d.sleepBase);
  return (
    <Card title="Last night's sleep" className={feature ? "card-feature" : ""} action={<CardLink href="/analysis/sleep">Sleep trends</CardLink>}>
      {s ? (
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-end gap-x-6 gap-y-1">
            <div className="text-[34px] font-extrabold leading-none tracking-tight">{hoursToHm(s.total_sleep_hr)}</div>
            <div className="text-sm text-ink-2">{fmtTime(s.sleep_start)} – {fmtTime(s.sleep_end)}</div>
            {avg !== null ? <div className="text-xs text-ink-3">28-day avg {hoursToHm(avg)}</div> : null}
          </div>
          <div className={feature ? "rounded-2xl bg-[rgba(6,11,38,0.72)] p-4 [--ink-2:#a0aec0]" : ""}>
            <StageBar deep={Number(s.deep_hr ?? 0)} core={Number(s.core_hr ?? 0)} rem={Number(s.rem_hr ?? 0)} awake={Number(s.awake_hr ?? 0)} />
          </div>
        </div>
      ) : <Empty>No sleep recorded for this night.</Empty>}
    </Card>
  );
}

/** Nothing on rest days. */
export function SessionCard({ d }: { d: DayData }) {
  if (!d.sessions.length) return null;
  return (
    <Card title="Training session" action={<CardLink href="/analysis/training">Progress</CardLink>}>
      {d.sessions.map((s) => (
        <div key={s.session_id} className="mb-3 last:mb-0">
          <div className="mb-2 flex flex-wrap items-center gap-2 text-sm">
            <span className="chip chip-accent">{s.day_name}</span>
            {/* The day page shows what was typed, at the gym it was done (ADR-096). */}
            {isGym(s.gym) ? <span className="text-ink-2">{gymLabel(s.gym)}</span> : null}
            {d.flags.filter((f) => f.session_id === s.session_id && f.scope === "session").map((f) => <FlagChip key={f.id} kind={f.kind} />)}
            {s.start_time ? <span className="text-ink-2">Started {String(s.start_time).slice(0, 5)}</span> : null}
            {s.duration_min ? <span className="text-ink-2">· {fmtNum(s.duration_min)} min</span> : null}
            {s.session_note ? <span className="text-ink-2">· {s.session_note}</span> : null}
            <Link href={`/analysis/compare?b=${s.session_id}`} className="ml-auto text-xs font-semibold text-[var(--accent-ink)] hover:underline">Compare with the last {s.day_name}</Link>
          </div>
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th>Exercise</th><th className="num">Sets</th><th className="num">Top weight</th><th className="num">Avg RIR</th><th className="num">Avg rest</th></tr></thead>
              <tbody>
                {d.exercises.filter((e) => e.session_id === s.session_id).map((e) => (
                  <tr key={e.exercise}><td>{e.exercise}</td><td className="num">{e.sets}</td>
                    <td className="num">{fmtNum(e.logged_top_weight ?? e.top_weight, 1)}</td><td className="num">{e.avg_rir ?? "—"}</td>
                    <td className="num">{e.avg_rest === null || e.avg_rest === undefined ? "—" : `${e.avg_rest} min`}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
          {d.skipped.filter((k) => k.session_id === s.session_id).length ? (
            <p className="mt-2 text-sm text-ink-2">Skipped: {d.skipped.filter((k) => k.session_id === s.session_id)
              .map((k) => `${k.exercise}${k.reason ? ` (${k.reason})` : ""}`).join(", ")}</p>
          ) : null}
          {[...new Set(d.swaps.filter((w) => w.session_id === s.session_id).map((w) => w.original))].map((o) => {
            const sets = d.swaps.filter((w) => w.session_id === s.session_id && w.original === o);
            return <p key={o} className="mt-1 text-sm text-ink-2">{sets[0].substitute} (swap for {o}, not counted for it): {sets.map((w) => `${w.weight}×${w.reps}${w.rir !== null ? ` @${w.rir}` : ""}`).join(", ")}</p>;
          })}
        </div>
      ))}
    </Card>
  );
}

export function NotesCard({ d }: { d: DayData }) {
  return (
    <Card title="Notes" action={<Link href="/log" className="btn !py-1.5"><Plus className="h-3.5 w-3.5" /> Add note</Link>}>
      {d.notes.length ? (
        <ul className="flex flex-col gap-2 text-sm">
          {d.notes.map((n) => (
            <li key={n.id} className="flex flex-wrap items-center gap-2">
              {n.category ? <span className="chip chip-progress">{n.category}</span> : null}
              <span>{n.text}</span>
              {n.minutes ? <span className="text-ink-2">· {fmtNum(n.minutes)} min</span> : null}
              {n.distance_mi ? <span className="text-ink-2">· {fmtNum(n.distance_mi, 2)} mi</span> : null}
            </li>
          ))}
        </ul>
      ) : <p className="text-sm text-ink-2">Nothing logged for this day. Sick, travel, a run? Notes give the analysis context.</p>}
    </Card>
  );
}

/** Flags on this day's data, and a form to flag anything that's off (different gym, bad weigh-in…). */
export function DataQualityCard({ d }: { d: DayData }) {
  const sessionName = new Map(d.sessions.map((s) => [s.session_id, `${s.day_name} session`]));
  const targets = [
    ...d.sessions.flatMap((s) => [
      { value: `session:${s.session_id}`, label: `Whole ${s.day_name} session` },
      ...d.exercises.filter((e) => e.session_id === s.session_id).map((e) => ({ value: `exercise:${s.session_id}:${e.exercise}`, label: `${s.day_name}: ${e.exercise}` })),
    ]),
    { value: `metric:${d.day}:weight_body_mass`, label: "Weigh-in" },
    { value: `sleep:${d.day}`, label: "Sleep (night ending this day)" },
    { value: `metric:${d.day}:resting_heart_rate`, label: "Resting heart rate" },
    { value: `day:${d.day}`, label: "All health data this day" },
  ];
  return (
    <Card title="Data quality" subtitle="Flag anything that shouldn't be judged normally. The coach sees flags and can add its own; every one can be cleared.">
      <div className="flex flex-col gap-4">
        <FlagList flags={d.flags} labelFor={(f) => (f.session_id ? sessionName.get(f.session_id) : undefined)} empty="Nothing flagged for this day." />
        <FlagForm targets={targets} back={`/day/${d.day}`} />
      </div>
    </Card>
  );
}

/** The full per-day page (/day/[date]). */
export async function DayView({ db, day }: { db: Db; day: string }) {
  const d = await loadDay(db, day);
  return (
    <div className="flex flex-col gap-6">
      <DayHeader d={d} mode="day" />
      <MetricGroups d={d} />
      <div className="grid gap-4 lg:grid-cols-2">
        <SleepCard d={d} />
        {d.sessions.length ? <SessionCard d={d} /> : <NotesCard d={d} />}
      </div>
      {d.sessions.length ? <NotesCard d={d} /> : null}
      <DataQualityCard d={d} />
    </div>
  );
}
