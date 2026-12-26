import { headers } from "next/headers";
import { Download } from "lucide-react";
import { Card, Empty, PageHeader } from "@/components/ui";
import { SectionTabs } from "@/components/section-tabs";
import { VaultKeyForm } from "@/components/vault-key-form";
import { fmtDateTime } from "@/lib/format";
import { requireOwner } from "@/lib/supabase/server";
import { revokeVaultKey } from "./actions";
import { SubmitButton } from "@/components/submit-button";
import { failedReads } from "@/lib/queries/read";

/** Settings > Obsidian: put the coach's notes into the desktop Obsidian vault. */
export default async function ObsidianPage() {
  const { supabase } = await requireOwner();
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "your-app.vercel.app";
  const base = `${host.startsWith("localhost") || host.startsWith("127.") ? "http" : "https"}://${host}`;
  const keysRead = await supabase.from("vault_keys").select("id, label, created_at, last_used_at, revoked_at").order("created_at", { ascending: false });
  failedReads("settings obsidian", { keys: keysRead });
  const keys = keysRead.data;
  const live = (keys ?? []).filter((k) => !k.revoked_at);

  return (
    <main className="flex flex-col gap-6">
      <PageHeader eyebrow="Settings" title="Obsidian"
        subtitle="Puts the coach's notes and the project docs into your Obsidian vault on the PC, and keeps them updated every morning."
        tabs={<SectionTabs current="/settings/obsidian" />} />

      <div className="grid items-start gap-5 lg:grid-cols-3">
        <Card className="lg:col-span-2" title="Set up the PC (one time, about a minute)" subtitle="Windows. Nothing to install: it uses PowerShell, which Windows already has.">
          <VaultKeyForm base={base} />
          <ol className="mt-5 flex list-decimal flex-col gap-1.5 pl-5 text-sm text-ink-2">
            <li>Create the key above and copy the command.</li>
            <li>On the PC, open PowerShell, paste, press Enter. It downloads the notes right away.</li>
            <li>In Obsidian, open the vault and start at <b>Coach/Coach Home</b>. Press Ctrl+G for the graph view.</li>
            <li>From then on, a Windows scheduled task (“Coach vault sync”) updates it at 2:15 PM (after the coach&apos;s last morning run) and whenever you sign in.</li>
          </ol>
        </Card>

        <Card title="What it writes" subtitle="And what it never touches">
          <ul className="flex flex-col gap-2 text-sm text-ink-2">
            <li><b className="text-ink">Coach/</b>: Coach Home, Memory, daily notes, weekly reviews, one note per lift, commitments, life areas, all linked.</li>
            <li><b className="text-ink">Project/</b>: how the dashboard works (architecture, decisions, guides).</li>
            <li>Nothing else in your vault is touched, and nothing is ever deleted. Edits you make inside Coach/ get overwritten on the next sync, so keep your own notes elsewhere.</li>
            <li>The key can only download notes. Revoke it below any time.</li>
          </ul>
          <a className="btn mt-4" href="/download/vault"><Download size={15} aria-hidden /> Download as .zip instead</a>
        </Card>
      </div>

      <Card title="Sync keys" subtitle="Last used updates each time the PC syncs">
        {keys?.length ? (
          <ul className="flex flex-col divide-y divide-[var(--border)] text-sm">
            {keys.map((k) => (
              <li key={k.id} className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0">
                <div>
                  <p className="font-medium">{k.label} {k.revoked_at ? <span className="chip chip-nodata ml-1">Revoked</span> : <span className="chip chip-complete ml-1">Active</span>}</p>
                  <p className="text-xs text-ink-2">Created {fmtDateTime(k.created_at)} · {k.last_used_at ? `last synced ${fmtDateTime(k.last_used_at)}` : "never used yet"}</p>
                </div>
                {!k.revoked_at ? <form action={revokeVaultKey}><input type="hidden" name="id" value={k.id} /><SubmitButton className="btn btn-ghost">Revoke</SubmitButton></form> : null}
              </li>
            ))}
          </ul>
        ) : <Empty>No keys yet. Create one above.</Empty>}
        {live.length > 1 ? <p className="mt-3 text-xs text-ink-2">You have {live.length} active keys. Revoke any you no longer use.</p> : null}
      </Card>

      <Card title="Other ways" subtitle="If PowerShell isn't an option">
        <ul className="flex flex-col gap-1.5 text-sm text-ink-2">
          <li>Mac/Linux with Node: <code>COACH_API_TOKEN=&lt;key&gt; node scripts/coach/sync-vault.mjs ~/vault</code> from the repo.</li>
          <li>Phone or anywhere: read everything in the dashboard under Coach → Vault.</li>
          <li>Remove from the PC: in PowerShell run <code>powershell -ExecutionPolicy Bypass -File &quot;$env:LOCALAPPDATA\CoachVault\coach-sync.ps1&quot; -Uninstall</code> (your notes stay).</li>
        </ul>
      </Card>
    </main>
  );
}
