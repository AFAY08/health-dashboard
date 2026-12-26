/**
 * The frame every dashboard page uses: the section's eyebrow, the page title, a one-line summary,
 * the section's tabs (from `lib/nav.ts`), then the page's content with the standard spacing.
 * A new page is this plus its content; its title and tabs come from the nav registry, so adding
 * a tab in `lib/nav.ts` is all it takes for the page to show up in the sidebar, bottom bar and tabs.
 */
import type { ReactNode } from "react";
import { sectionFor } from "@/lib/nav";
import { PageHeader } from "./ui";
import { SectionTabs } from "./section-tabs";

export function SectionPage({ path, title, subtitle, actions, children, narrow = false }: {
  /** The page's own path, as listed in `lib/nav.ts` (e.g. "/analysis/sleep"). */
  path: string;
  /** Defaults to the tab's label in `lib/nav.ts`. */
  title?: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  /** A single-column page (forms, the gym logger) instead of the full width. */
  narrow?: boolean;
}) {
  const section = sectionFor(path);
  const tab = section.tabs.find((t) => t.href === path);
  return (
    <main className={`flex flex-col gap-5 md:gap-6 ${narrow ? "mx-auto w-full max-w-3xl" : ""}`}>
      <PageHeader eyebrow={section.label} title={title ?? tab?.label ?? section.label} subtitle={subtitle}
        actions={actions} tabs={<SectionTabs current={path} />} />
      {children}
    </main>
  );
}
