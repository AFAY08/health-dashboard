"use client";
import { useActionState, useState } from "react";
import { Copy, KeyRound } from "lucide-react";
import { createVaultKey, type KeyState } from "@/app/(app)/settings/obsidian/actions";

/** The one-time install command for Windows. The key appears only here, once. */
export function installCommand(base: string, vault: string, key: string) {
  return `iwr -UseBasicParsing ${base}/api/analysis/vault/sync.ps1 -OutFile "$env:TEMP\\coach-sync.ps1"; ` +
    `powershell -NoProfile -ExecutionPolicy Bypass -File "$env:TEMP\\coach-sync.ps1" -Install -Vault "${vault}" -Key "${key}"`;
}

export function VaultKeyForm({ base }: { base: string }) {
  const [state, action, pending] = useActionState<KeyState, FormData>(createVaultKey, {});
  const [copied, setCopied] = useState(false);
  const cmd = state.key && state.vault ? installCommand(base, state.vault, state.key) : null;
  return (
    <div className="flex flex-col gap-4 text-sm">
      <form action={action} className="grid gap-3 sm:grid-cols-[1fr_10rem_auto] sm:items-end">
        <label className="flex flex-col gap-1.5"><span className="text-xs font-medium text-ink-2">Vault folder on the PC</span>
          <input name="vault" className="input" defaultValue="C:\Users\you\vault" spellCheck={false} /></label>
        <label className="flex flex-col gap-1.5"><span className="text-xs font-medium text-ink-2">Label</span>
          <input name="label" className="input" defaultValue="Desktop" maxLength={60} /></label>
        <button className="btn btn-primary" type="submit" disabled={pending}><KeyRound size={15} aria-hidden /> {pending ? "Creating…" : "Create key & command"}</button>
      </form>
      {state.error ? <p className="chip chip-bad">{state.error}</p> : null}
      {cmd ? (
        <div className="flex flex-col gap-2">
          <p className="text-ink-2">Open <b>PowerShell</b> on the PC (Start, type “PowerShell”, Enter), paste this, press Enter. <b>It is shown only once.</b></p>
          <pre className="overflow-x-auto whitespace-pre-wrap break-all rounded-lg border border-[var(--border)] bg-[var(--muted-bg)] p-3 font-mono text-xs">{cmd}</pre>
          <div><button type="button" className="btn" onClick={() => { navigator.clipboard?.writeText(cmd).then(() => setCopied(true), () => setCopied(false)); }}>
            <Copy size={15} aria-hidden /> {copied ? "Copied" : "Copy command"}</button></div>
        </div>
      ) : null}
    </div>
  );
}
