import { SyncButton } from "@/components/sync-button";
import { Card, Notice, PageHeader, Stat } from "@/components/ui";
import { SectionTabs } from "@/components/section-tabs";
import { fmtDateTime } from "@/lib/format";
import { FILE_KINDS, FILE_STATUSES, pipelineOverview } from "@/lib/queries/pipeline";
import { requireOwner } from "@/lib/supabase/server";
import { syncNow } from "@/app/(app)/actions";

// "Sync now" runs a full ingest inside the server action.
export const maxDuration = 300;

export default async function PipelinePage({ searchParams }: PageProps<"/settings/system">) {
  const sp = await searchParams;
  const { supabase } = await requireOwner();
  const p = await pipelineOverview(supabase);
  const lastRun = p.runs[0];

  return (
    <main className="flex flex-col gap-6">
      <PageHeader tabs={<SectionTabs current="/settings/system" />} eyebrow="Settings" title="System"
        subtitle="Ingest checks Drive every 15 minutes, 7 AM to 1 PM Eastern. The coach runs once yesterday's full health file is in (checked at 9, 10, 11 AM and noon)."
        actions={<form action={syncNow}><SyncButton /></form>} />
      {sp.synced ? <Notice>Sync finished: {String(sp.synced)}</Notice> : null}

      <div className="grid grid-cols-2 gap-x-6 gap-y-6 md:grid-cols-4">
        <Stat label="Last sync" value={lastRun ? fmtDateTime(lastRun.started_at) : "—"} sub={lastRun?.trigger} />
        <Stat label="Last analysis" value={p.lastAnalysis ? fmtDateTime(p.lastAnalysis.created_at) : "—"} sub={p.lastAnalysis ? `through ${p.lastAnalysis.through_date}` : "none yet"} />
        <Stat label="Files ingested" value={String(p.ingested)} />
        <Stat label="Need attention" value={String(p.needAttention)} tone={p.needAttention ? "bad" : "good"} />
      </div>

      <Card title="Needs attention">
        {!p.problems.length ? <p className="text-sm text-ink-2">Nothing. Every file is ingested.</p> : (
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th>File</th><th>Status</th><th className="num">Attempts</th><th>Error</th></tr></thead>
              <tbody>{p.problems.map((f) => (
                <tr key={f.id}><td>{f.name}</td><td><span className={`chip ${f.status === "quarantined" || f.status === "failed" ? "chip-bad" : "chip-progress"}`}>{f.status}</span></td>
                  <td className="num">{f.attempts}</td><td className="text-xs">{f.error ?? ""}</td></tr>
              ))}</tbody>
            </table>
          </div>
        )}
      </Card>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card title="Files by type">
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th>Type</th>{FILE_STATUSES.map((s) => <th key={s} className="num">{s}</th>)}</tr></thead>
              <tbody>{FILE_KINDS.map((k) => (
                <tr key={k}><td className="capitalize">{k}</td>{FILE_STATUSES.map((s) => <td key={s} className="num">{p.count(k, s)}</td>)}</tr>
              ))}</tbody>
            </table>
          </div>
        </Card>
        <Card title="Recent runs">
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th>Started</th><th>Trigger</th><th className="num">New</th><th className="num">Ingested</th><th className="num">Problems</th></tr></thead>
              <tbody>{p.runs.map((r) => (
                <tr key={r.id} title={r.error ?? ""}>
                  <td>{fmtDateTime(r.started_at)}</td><td className="text-ink-2">{r.trigger}</td><td className="num">{r.files_new}</td>
                  <td className="num">{r.files_ingested}</td>
                  <td className="num">{r.files_failed + r.files_quarantined}{r.error && !r.finished_at ? " (crashed)" : ""}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        </Card>
      </div>
    </main>
  );
}
