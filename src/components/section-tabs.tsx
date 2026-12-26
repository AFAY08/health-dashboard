/** The tab row of a page's section (from `lib/nav.ts`). */
import { sectionFor } from "@/lib/nav";
import { Tabs } from "./ui";

export function SectionTabs({ current }: { current: string }) {
  const section = sectionFor(current);
  if (section.tabs.length < 2) return null;
  return <Tabs items={section.tabs} current={current} label={section.label} />;
}
