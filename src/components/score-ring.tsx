/** Home's score rings (ADR-098): a 0-100% circle with its label; "—" until something is in. */
export function ScoreRing({ label, pct, sub }: { label: string; pct: number | null; sub: string }) {
  const r = 42, c = 2 * Math.PI * r;
  const tone = pct === null ? "var(--ink-3)" : pct >= 75 ? "var(--good)" : pct >= 50 ? "var(--warn)" : "var(--bad)";
  return (
    <div className="card flex flex-col items-center gap-2 !p-4">
      <div className="relative h-28 w-28">
        <svg viewBox="0 0 100 100" className="h-full w-full -rotate-90" aria-hidden>
          <circle cx="50" cy="50" r={r} fill="none" stroke="var(--muted-bg)" strokeWidth="9" />
          {pct !== null ? <circle cx="50" cy="50" r={r} fill="none" stroke={tone} strokeWidth="9" strokeLinecap="round"
            strokeDasharray={`${(Math.max(0, Math.min(100, pct)) / 100) * c} ${c}`} /> : null}
        </svg>
        <span className="absolute inset-0 grid place-items-center text-[26px] font-bold tabular-nums">{pct === null ? "—" : `${pct}%`}</span>
      </div>
      <div className="text-center">
        <div className="text-sm font-semibold">{label}</div>
        <div className="text-xs text-ink-2">{sub}</div>
      </div>
    </div>
  );
}
