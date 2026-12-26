import Link from "next/link";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { TrendChart } from "@/components/charts";
import { Card, Empty, PageHeader } from "@/components/ui";
import { SectionTabs } from "@/components/section-tabs";
import { fmtDay } from "@/lib/format";
import { liftSummaries, type LiftSummary } from "@/lib/lifts";
import { coachRawCached } from "@/lib/queries/coach";
import { requireOwner } from "@/lib/supabase/server";

const md = (day: string) => `${Number(day.slice(5, 7))}/${Number(day.slice(8, 10))}`;
const n = (x: number) => (Number.isInteger(x) ? String(x) : x.toFixed(1));

/**
 * Analytics → Lifts (the owner, 2026-12-19, ADR-098): every lift by day type with its best set, last session
 * and the change over 4 weeks; `?lift=` opens one lift's e1RM chart and every session.
 */
export default async function LiftsPage({ searchParams }: PageProps<"/analysis">) {
  const sp = await searchParams;
  const { supabase } = await requireOwner();
  const raw = await coachRawCached(supabase);
  const lifts = liftSummaries(raw.sets);
  const byName = new Map(lifts.map((l) => [l.exercise, l]));
  const picked = typeof sp.lift === "string" ? byName.get(sp.lift) ?? null : null;
  const header = <PageHeader eyebrow="Analytics" title="Lifts" subtitle="Working sets, last 180 days." tabs={<SectionTabs current="/analysis" />} />;

  if (picked) return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-4">
      {header}
      <Link href="/analysis" className="flex items-center gap-1 text-sm text-ink-2 hover:text-ink"><ChevronLeft className="h-4 w-4" aria-hidden /> All lifts</Link>
      <Card title={picked.exercise} subtitle={<Headline l={picked} />}>
        {picked.sessions.length >= 2
          ? <TrendChart data={[...picked.sessions].reverse().map((s) => ({ day: s.day, value: s.e1rm }))} unit="lb" digits={0} height={220} />
          : <p className="text-sm text-ink-2">The chart starts at 2 sessions.</p>}
      </Card>
      <Card title="Every session">
        <ul className="flex flex-col divide-y divide-[var(--border)]">
          {picked.sessions.map((s) => (
            <li key={s.session_id}>
              <Link href={`/day/${s.day}`} className="flex items-baseline gap-3 py-2.5 text-sm hover:text-[var(--accent-ink)]">
                <span className="w-24 shrink-0 text-ink-2">{fmtDay(s.day)}</span>
                <span className="min-w-0 flex-1 tabular-nums">{s.sets}</span>
                <span className="shrink-0 tabular-nums text-ink-3">{Math.round(s.e1rm)}</span>
              </Link>
            </li>
          ))}
        </ul>
      </Card>
    </main>
  );

  // Program order by day type; lifts no longer in the program last.
  const groups = new Map<string, LiftSummary[]>();
  for (const p of [...raw.program].sort((a, b) => a.order - b.order)) {
    const l = byName.get(p.exercise);
    if (l) { (groups.get(p.day_name) ?? groups.set(p.day_name, []).get(p.day_name)!).push(l); byName.delete(p.exercise); }
  }
  if (byName.size) groups.set("Not in the program", [...byName.values()].sort((a, b) => a.exercise.localeCompare(b.exercise)));

  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-4">
      {header}
      {!lifts.length ? <Empty>No sessions yet.</Empty> : [...groups].map(([day, list]) => (
        <Card key={day} title={day}>
          <ul className="flex flex-col divide-y divide-[var(--border)]">
            {list.map((l) => (
              <li key={l.exercise}>
                <Link href={`/analysis?lift=${encodeURIComponent(l.exercise)}`} className="flex items-center gap-3 py-3 hover:text-[var(--accent-ink)]">
                  <span className="min-w-0 flex-1">
                    <span className="block font-semibold">{l.exercise}</span>
                    <span className="block truncate text-xs text-ink-2 tabular-nums">{l.last ? `Last ${md(l.last.day)}: ${l.last.sets}` : ""}</span>
                  </span>
                  <span className="shrink-0 text-right text-xs tabular-nums">
                    {l.best ? <span className="block font-semibold text-ink">Best {n(l.best.weight)}×{l.best.reps}</span> : null}
                    <Change pct={l.change4w} />
                  </span>
                  <ChevronRight className="h-4 w-4 shrink-0 text-ink-3" aria-hidden />
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      ))}
    </main>
  );
}

function Change({ pct }: { pct: number | null }) {
  if (pct === null) return null;
  const tone = pct > 0 ? "text-[var(--good)]" : pct < 0 ? "text-[var(--bad)]" : "text-ink-2";
  return <span className={`block ${tone}`}>{pct > 0 ? "+" : ""}{pct}% in 4 wk</span>;
}

function Headline({ l }: { l: LiftSummary }) {
  return <>{l.best ? `Best ${n(l.best.weight)}×${l.best.reps} on ${fmtDay(l.best.day)}` : "No best set yet"}{l.change4w !== null ? ` · ${l.change4w > 0 ? "+" : ""}${l.change4w}% e1RM in 4 weeks` : ""} · {l.sessions.length} sessions</>;
}
