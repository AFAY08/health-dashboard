import Link from "next/link";
import { ArrowDown, ArrowRight, ArrowUp, Minus, Trophy } from "lucide-react";
import { Card } from "@/components/ui";
import { T } from "@/lib/coach/detectors/config";
import type { SessionSummary } from "@/lib/workout-summary";

const READ = {
  up: { icon: ArrowUp, cls: "text-[var(--good)]", label: "up" },
  same: { icon: Minus, cls: "text-ink-2", label: "same" },
  down: { icon: ArrowDown, cls: "text-[var(--bad)]", label: "down" },
} as const;

/** After Submit (ADR-047): "Finished." and what the session gave back. */
export function SessionSummaryCard({ s, dayHref, dayLabel }: { s: SessionSummary | null; dayHref: string; dayLabel: string }) {
  const nothing = s && !s.prs.length && !s.tries.length && !s.lifts.length && !s.earned.length && !s.cap?.length;
  return (
    <Card glow title={<span className="flex items-center gap-2"><Trophy className="h-4 w-4 text-[var(--warn)]" aria-hidden /> Finished.</span>}
      action={<Link href={dayHref} className="inline-flex items-center gap-1 text-sm font-semibold text-[var(--accent-ink)]">{dayLabel} <ArrowRight className="h-3.5 w-3.5" aria-hidden /></Link>}>
      {!s ? <p className="text-sm text-ink-3">The summary didn&apos;t load; the session is saved.</p> : (
        <div className="flex flex-col gap-3 text-sm">
          {/* The 1 RIR cap on Squat and SLDL first: a broken cap is the one safety line here (ADR-086). */}
          {s.cap?.map((c) => c.kept
            ? <p key={c.exercise} className="text-[var(--good)]"><b>1 RIR cap kept:</b> {c.exercise} ({c.line})</p>
            : <p key={c.exercise} className="font-semibold text-[var(--warn)]">Under the 1 RIR cap: {c.exercise} {c.line}. Next time end every set with a rep left.</p>)}
          {s.prs.length ? <ul className="flex flex-col gap-1">{s.prs.map((p) => <li key={p} className="font-semibold text-[var(--good)]">PR: {p}</li>)}</ul> : null}
          {s.earned.length ? <p><b>Weight up next time:</b> {s.earned.join(", ")}</p> : null}
          {s.tries.length ? (
            <p><b>Try:</b> {s.tries.map((t) => `${t.exercise} ${t.met} of ${t.of}`).join(" · ")}</p>
          ) : null}
          {s.lifts.length ? (
            <ul className="flex flex-col gap-1">
              {s.lifts.map((l) => { const r = READ[l.read]; const I = r.icon; return (
                <li key={l.exercise} className="flex flex-wrap items-center gap-2">
                  <I className={`h-4 w-4 shrink-0 ${r.cls}`} aria-label={r.label} />
                  <span className="font-semibold">{l.exercise}</span>
                  <span className="text-ink-2">{l.top} · {l.pct > 0 ? "+" : ""}{l.pct}% (wobble ±{l.wobblePct}%)</span>
                </li>); })}
            </ul>
          ) : null}
          {s.offPlan?.length ? (
            <div><b>Your picks:</b><ul className="mt-1 flex flex-col gap-0.5 text-ink-2">{s.offPlan.map((o) => <li key={o}>{o}</li>)}</ul></div>
          ) : null}
          {s.notCompared.length ? <p className="text-xs text-ink-3">Not compared: {s.notCompared.map((n) => `${n.exercise} (${WHY[n.why] ?? n.why})`).join(", ")}</p> : null}
          {nothing ? <p className="text-ink-3">Nothing to compare yet: each lift needs a few sessions before up or down means anything.</p> : null}
        </div>
      )}
    </Card>
  );
}
const WHY: Record<string, string> = { gym: "first sessions after a gym switch set its numbers", flagged: "not comparable", rest: "rest moved", first: "first session", history: `needs ${T.signal.minChanges + 1} sessions`, gap: "last session over 3 weeks ago" };
