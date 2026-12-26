/**
 * Shared presentational building blocks. Server-safe (no hooks). Styling lives in globals.css
 * (.card, .chip, .btn, ...); prefer these components over repeating class strings in pages.
 */
import Link from "next/link";
import type { ReactNode } from "react";
import { AlertTriangle } from "lucide-react";
import type { DayStatus } from "@/lib/types";

/**
 * Page title block. Admin-style: big title and a one-line summary, then an underlined
 * tab row (sibling pages) with the page's actions on its right. On desktop the right
 * edge is kept clear for the top-bar icons rendered by the layout.
 */
export function PageHeader({ eyebrow, title, subtitle, actions, tabs, compact = false }: {
  eyebrow?: ReactNode; title: ReactNode; subtitle?: ReactNode; actions?: ReactNode; tabs?: ReactNode;
  /** A small title on a phone, so the page's first card sits higher (Today, ADR-065). */
  compact?: boolean;
}) {
  return (
    <header className="flex flex-col gap-3 md:gap-5">
      <div className="min-w-0">
        {eyebrow ? <div className="eyebrow hidden md:block">{eyebrow}</div> : null}
        <h1 className={`${compact ? "text-[17px]" : "text-[24px]"} font-bold leading-tight tracking-tight md:mt-1 md:text-[32px]`}>{title}</h1>
        {subtitle ? <p className="mt-1 text-sm text-ink-2 md:mt-1.5 md:text-[15px]">{subtitle}</p> : null}
      </div>
      {tabs || actions ? (
        <div className="flex flex-wrap items-end justify-between gap-x-3 gap-y-2 border-b border-line">
          {tabs ?? <span />}
          {actions ? <div className="flex flex-wrap items-center gap-2 pb-2.5">{actions}</div> : null}
        </div>
      ) : null}
    </header>
  );
}

/**
 * Underlined tab links. `current` is the href of the page being shown. A `desktopOnly` tab (ADR-040)
 * is also hidden in the browser on a phone-sized touch screen (the server already drops it for a phone's user agent).
 */
export function Tabs({ items, current, label = "Section" }: { items: { href: string; label: string }[]; current: string; label?: string }) {
  return (
    <nav className="tabs" aria-label={label}>
      {items.map((t) => <Link key={t.href} href={t.href} aria-current={t.href === current ? "page" : undefined}>{t.label}</Link>)}
    </nav>
  );
}

export function Card({ title, subtitle, action, children, className = "", glow = false, id }: {
  title?: ReactNode; subtitle?: ReactNode; action?: ReactNode; children?: ReactNode; className?: string; glow?: boolean; id?: string;
}) {
  return (
    <section id={id} className={`card ${glow ? "card-glow" : ""} ${className}`}>
      {title || action ? (
        <div className="mb-4 flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
          <div className="min-w-[11rem] flex-1">
            {title ? <h2 className="card-title">{title}</h2> : null}
            {subtitle ? <p className="card-sub">{subtitle}</p> : null}
          </div>
          {action ? <div className="max-w-full shrink-0">{action}</div> : null}
        </div>
      ) : null}
      {children}
    </section>
  );
}

export function StatusChip({ status, overridden }: { status: DayStatus; overridden?: boolean }) {
  const map: Record<DayStatus, [string, string]> = {
    complete: ["chip-complete", "Complete"],
    incomplete: ["chip-incomplete", "Incomplete · food not counted"],
    in_progress: ["chip-progress", "In progress"],
    no_data: ["chip-nodata", "No health data"],
  };
  const [cls, label] = map[status];
  return <span className={`chip ${cls}`}>{label}{overridden ? " · set manually" : ""}</span>;
}

export function Empty({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-start gap-3 rounded-xl border border-dashed border-line px-4 py-5 text-sm text-ink-2">
      <div>{children}</div>
      {action}
    </div>
  );
}

/** KPI figure: label, big value, optional sub line. Borderless; sits in a grid strip. */
export function Stat({ label, value, unit, sub, tone }: {
  label: ReactNode; value: ReactNode; unit?: string; sub?: ReactNode; tone?: "good" | "bad" | "warn";
}) {
  const color = tone === "good" ? "text-[var(--good)]" : tone === "bad" ? "text-[var(--bad)]" : tone === "warn" ? "text-[var(--warn)]" : "";
  return (
    <div className="min-w-0">
      <div className="kpi-label">{label}</div>
      <div className={`kpi-value mt-1 ${color}`}>
        {value}{unit ? <span className="ml-1 text-sm font-semibold text-ink-3">{unit}</span> : null}
      </div>
      {sub ? <div className="mt-1 text-xs text-ink-2">{sub}</div> : null}
    </div>
  );
}

/** Colored change with an arrow. `good` decides the color; null = neutral. */
export function Delta({ value, good, children, title }: { value: number; good: boolean | null; children: ReactNode; title?: string }) {
  const cls = good === null ? "delta-flat" : good ? "delta-good" : "delta-bad";
  return (
    <span className={`delta ${cls}`} title={title}>
      <span aria-hidden className="text-[9px]">{value >= 0 ? "▲" : "▼"}</span>{children}
    </span>
  );
}

/** Small accent link for a Card's `action` slot ("All insights", "Progress"). */
export function CardLink({ href, children }: { href: string; children: ReactNode }) {
  return <Link href={href} className="text-xs font-semibold text-[var(--accent-ink)] hover:underline pointer-coarse:-my-3 pointer-coarse:inline-block pointer-coarse:px-1 pointer-coarse:py-3">{children}</Link>;
}

/** Red alert strip. With `href` the whole strip is a link. */
export function Banner({ children, href, icon = true }: { children: ReactNode; href?: string; icon?: boolean }) {
  const cls = "flex items-center gap-2 rounded-xl border border-[rgba(255,92,92,0.3)] bg-[var(--bad-soft)] px-4 text-sm text-[var(--bad)]";
  const body = <>{icon ? <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden /> : null} <span>{children}</span></>;
  return href
    ? <Link href={href} className={`${cls} py-2.5`}>{body}</Link>
    : <div className={`${cls} py-3`} role="alert">{body}</div>;
}

/** Green confirmation strip ("Saved", "Sync finished"). */
export function Notice({ children }: { children: ReactNode }) {
  return <div className="rounded-xl border border-line bg-[var(--good-soft)] px-4 py-2.5 text-sm text-[var(--good)]">{children}</div>;
}
