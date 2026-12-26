"use client";

import { Suspense, use } from "react";
import Link, { useLinkStatus } from "next/link";
import { usePathname } from "next/navigation";
import { HeartPulse, type LucideIcon } from "lucide-react";
import { SECTIONS, sectionFor } from "@/lib/nav";

/** Top-right switch between the dashboard and the gym logger (/log/workout). */
function ModeToggle({ path }: { path: string }) {
  const gym = path.startsWith("/log/workout");
  const cls = (on: boolean) => `rounded-full px-3 py-1.5 text-sm font-semibold ${on ? "bg-[image:var(--accent-grad)] text-white" : "text-ink-2 hover:text-ink"}`;
  return (
    <nav aria-label="Mode" className="flex rounded-full border border-line bg-[rgba(6,11,38,0.88)] p-0.5 backdrop-blur-xl">
      <Link href="/" className={cls(!gym)} aria-current={!gym ? "page" : undefined}>Dashboard</Link>
      {/* prefetch: the section pages load in the background as soon as the app opens, so a tap shows them at once (ADR-035). */}
      <Link href="/log/workout" prefetch className={cls(gym)} aria-current={gym ? "page" : undefined}>Workout</Link>
    </nav>
  );
}

/** The tab's icon, swapped for a small spinner from the tap until the page starts to show. */
function TabIcon({ Icon, className }: { Icon: LucideIcon; className: string }) {
  const { pending } = useLinkStatus();
  return pending ? <span className="spinner spinner-sm" aria-hidden /> : <Icon className={className} aria-hidden />;
}

/**
 * The sync line arrives as a promise and streams in on its own (Suspense), so a page never waits for the
 * layout's reads before it starts rendering (fix night 2026-12-11: every page paid them first).
 */
export interface NavProps {
  pipeline: Promise<Pipeline>;
}
/** `unknown`: the health read failed; shown as a grey dot, never as healthy (green) or as a sync fault. */
type Pipeline = { ok: boolean; label: string; unknown?: boolean };
function SyncChip({ pipeline }: { pipeline: NavProps["pipeline"] }) {
  return !use(pipeline).ok ? <Link href="/settings/system" className="chip chip-bad">Sync</Link> : null;
}
function SyncLine({ pipeline }: { pipeline: NavProps["pipeline"] }) {
  return <SyncStatus pipeline={use(pipeline)} />;
}

function Brand() {
  return (
    <Link href="/" className="tap flex items-center gap-2.5">
      <span className="grid h-9 w-9 place-items-center rounded-xl bg-[image:var(--accent-grad)] shadow-[0_8px_22px_-8px_rgba(90,80,255,0.9)]">
        <HeartPulse className="h-[18px] w-[18px] text-white" aria-hidden />
      </span>
      <span className="text-[19px] font-extrabold tracking-tight">Health<span className="font-semibold text-ink-2">Log</span></span>
    </Link>
  );
}

/** Sync status: a quiet line when healthy, a warning link to Settings > System when not. */
function SyncStatus({ pipeline }: { pipeline: Pipeline }) {
  return pipeline.ok ? (
    <p className="flex items-center gap-2 px-6 text-xs text-ink-3">
      <span className="dot" style={{ background: pipeline.unknown ? "var(--ink-3)" : "var(--good)" }} aria-hidden /> <span className="truncate">{pipeline.label}</span>
    </p>
  ) : (
    <Link href="/settings/system" className="mx-3 flex items-center gap-2 rounded-xl border border-[rgba(255,100,100,0.4)] bg-[rgba(255,80,80,0.08)] px-3 py-2 text-xs font-semibold text-[var(--bad)]">
      <span className="dot" style={{ background: "var(--bad)" }} aria-hidden /> Data sync needs attention
    </Link>
  );
}

/**
 * Desktop: a sidebar with the three sections. Phone: a top bar with the brand and the Dashboard / Workout
 * switch, and a bottom tab bar with the same three sections. Pages show their section's tabs.
 */
export function AppNav({ pipeline }: NavProps) {
  const path = usePathname();
  const current = sectionFor(path);
  const sections = SECTIONS;
  return (
    <>
      <aside className="sticky top-0 hidden h-dvh w-60 shrink-0 flex-col gap-8 border-r border-line bg-[rgba(7,13,43,0.72)] py-6 backdrop-blur-xl lg:flex">
        <div className="px-6"><Brand /></div>
        <nav aria-label="Main" className="flex-1 overflow-y-auto">
          <ul className="flex flex-col gap-1.5">
            {sections.map((s) => {
              const active = s === current;
              const Icon = s.icon;
              return (
                <li key={s.href}>
                  <Link href={s.href} prefetch aria-current={active ? "page" : undefined}
                    className={`group mr-3 flex items-center gap-3.5 rounded-r-full py-2.5 pl-6 pr-4 transition-colors ${active
                      ? "bg-[image:var(--accent-grad)] text-white shadow-[0_10px_24px_-14px_rgba(90,80,255,0.95)]"
                      : "text-ink-2 hover:bg-[var(--muted-bg)] hover:text-ink"}`}>
                    <TabIcon Icon={Icon} className={`h-[19px] w-[19px] shrink-0 ${active ? "text-white" : "text-ink-3 group-hover:text-ink-2"}`} />
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="text-[14.5px] font-semibold">{s.label}</span>
                      <span className={`truncate text-[11.5px] ${active ? "text-white/75" : "text-ink-3"}`}>{s.hint}</span>
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>
        <Suspense fallback={<p className="px-6 text-xs text-ink-3">&nbsp;</p>}><SyncLine pipeline={pipeline} /></Suspense>
      </aside>

      <div className="bar-solid sticky top-0 z-30 flex items-center justify-between border-b px-4 py-2 pt-[max(0.5rem,env(safe-area-inset-top))] lg:hidden">
        <Brand />
        <div className="flex items-center gap-1">
          <Suspense fallback={null}><SyncChip pipeline={pipeline} /></Suspense>
          <ModeToggle path={path} />
        </div>
      </div>
      <div className="fixed right-6 top-4 z-40 hidden lg:block"><ModeToggle path={path} /></div>

      <nav aria-label="Main" className="bar-solid fixed inset-x-0 bottom-0 z-30 border-t pb-[env(safe-area-inset-bottom)] lg:hidden">
        <ul className="grid" style={{ gridTemplateColumns: `repeat(${sections.length}, minmax(0, 1fr))` }}>
          {sections.map((s) => {
            const active = s === current;
            const Icon = s.icon;
            return (
              <li key={s.href}>
                <Link href={s.href} prefetch aria-current={active ? "page" : undefined}
                  className={`relative flex flex-col items-center gap-1 py-2.5 text-[11px] font-semibold ${active ? "text-white" : "text-ink-3"}`}>
                  <span className={`grid h-7 w-12 place-items-center rounded-full ${active ? "bg-[image:var(--accent-grad)]" : ""}`}>
                    <TabIcon Icon={Icon} className="h-[18px] w-[18px]" />
                  </span>
                  {s.label}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
    </>
  );
}
