import Link from "next/link";
import { Check, Circle, Dumbbell, Flag as FlagIcon, X } from "lucide-react";
import { Banner, Card, PageHeader } from "@/components/ui";
import { ScoreRing } from "@/components/score-ring";
import { fmtDayLong } from "@/lib/format";
import { loadHome } from "@/lib/queries/home";
import { pipelineAlerts } from "@/lib/queries/pipeline";
import { requireOwner } from "@/lib/supabase/server";

/**
 * Home (the owner, 2026-12-19, ADR-098): the day's score and the week's in two rings, the flags (zero or more,
 * only real ones), and today's goal: the planned session and the day's targets, each ticked as its data comes in.
 */
export default async function HomePage() {
  const { supabase } = await requireOwner();
  const [h, alerts] = await Promise.all([loadHome(supabase), pipelineAlerts(supabase)]);
  const known = h.day.items.filter((i) => i.status !== "pending").length;

  return (
    <main className="mx-auto flex w-full max-w-2xl flex-col gap-4">
      {alerts.length ? <div className="flex flex-col gap-2" role="alert">{alerts.map((a) => <Banner key={a.text} href={a.href}>{a.text}</Banner>)}</div> : null}
      <PageHeader eyebrow="Today" title={fmtDayLong(h.today)} compact />

      <div className="grid grid-cols-2 gap-3">
        <ScoreRing label="Today" pct={h.day.pct} sub={h.day.items.length ? `${known} of ${h.day.items.length} in` : "No targets set"} />
        <ScoreRing label="This week" pct={h.week.pct} sub={h.week.of ? `${h.week.hit} of ${h.week.of} targets hit` : "Nothing in yet"} />
      </div>

      <Card title="Flags">
        {h.flags.length ? (
          <ul className="flex flex-col gap-2.5">
            {h.flags.map((f) => (
              <li key={f.key} className="flex items-start gap-2.5 text-[15px] leading-snug">
                <FlagIcon className="mt-0.5 h-4 w-4 shrink-0 text-[var(--warn)]" aria-hidden />
                <span>{f.text}</span>
              </li>
            ))}
          </ul>
        ) : <p className="text-sm text-ink-2">No flags today.</p>}
      </Card>

      <Card title="Today's goal">
        <ul className="flex flex-col divide-y divide-[var(--border)]">
          {h.day.items.map((i) => (
            <li key={i.key} className="flex items-center gap-3 py-2.5 text-[15px]">
              {i.status === "hit" ? <Check className="h-5 w-5 shrink-0 text-[var(--good)]" aria-label="Hit" />
                : i.status === "miss" ? <X className="h-5 w-5 shrink-0 text-[var(--bad)]" aria-label="Missed" />
                : <Circle className="h-5 w-5 shrink-0 text-ink-3" aria-label="Not in yet" />}
              <span className="flex-1 font-medium">{i.label}</span>
              <span className="text-sm tabular-nums text-ink-2">{i.detail}</span>
            </li>
          ))}
          {!h.planned ? <li className="py-2.5 text-sm text-ink-2">Rest day.</li> : null}
        </ul>
        {!h.day.items.length ? <p className="text-sm text-ink-2">Set targets in <Link href="/settings" className="underline">Settings → Goals</Link>.</p> : null}
        {h.planned && !h.doneToday ? (
          <Link href="/log/workout" className="btn btn-primary mt-3 w-full !py-3 text-base"><Dumbbell className="h-4 w-4" aria-hidden /> Start {h.planned}</Link>
        ) : null}
      </Card>
    </main>
  );
}
