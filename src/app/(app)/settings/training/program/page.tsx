import { Notice, PageHeader, Tabs } from "@/components/ui";
import { SectionTabs } from "@/components/section-tabs";
import { ProgramEditor } from "@/components/program-editor";
import { fmtDateTime } from "@/lib/format";
import { TRAINING_TABS } from "@/lib/nav";
import { toEditable } from "@/lib/program";
import { loadProgramEditor } from "@/lib/queries/program";
import { requireOwner } from "@/lib/supabase/server";

/**
 * Settings > Training program > Program: edit day types and exercises. Each save is a new program
 * version (the old one stays, for v7's comparability history).
 */
export default async function ProgramPage({ searchParams }: PageProps<"/settings/training/program">) {
  const sp = await searchParams;
  const { supabase } = await requireOwner();
  const p = await loadProgramEditor(supabase);
  const from = (s: string) => (s === "dashboard" ? "edited here" : "from the sheet");

  return (
    <main className="flex flex-col gap-4">
      <PageHeader tabs={<SectionTabs current="/settings/training/program" />} eyebrow="Settings" title="Training program"
        subtitle={p.current ? `Current version ${fmtDateTime(p.current.applied_at)}, ${from(p.current.source)}` : "No program yet"} />
      <Tabs items={TRAINING_TABS} current="/settings/training/program" label="Training program" />
      {sp.saved ? <Notice>Saved as a new version. New sessions and the next-session plan use it.</Notice> : null}
      <ProgramEditor key={p.current?.version ?? "none"} initial={toEditable(p.current?.payload ?? null)} exercises={p.exercises} />
      {p.history.length ? (
        <details className="card !p-4 text-sm">
          <summary className="cursor-pointer font-semibold">Earlier versions</summary>
          <ul className="mt-2 flex flex-col gap-1 text-ink-2">
            {p.history.map((v) => <li key={v.version}>{fmtDateTime(v.applied_at)}, {from(v.source)}</li>)}
          </ul>
        </details>
      ) : null}
    </main>
  );
}
