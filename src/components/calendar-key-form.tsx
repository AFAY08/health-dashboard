"use client";
import { useActionState, useState } from "react";
import { CalendarPlus, Copy } from "lucide-react";
import { createCalendarKey, type CalendarKeyState } from "@/app/(app)/settings/profile/actions";

/** Makes the private calendar feed URL and shows it once, with the iPhone steps (ADR-061). */
export function CalendarKeyForm({ host }: { host: string }) {
  const [state, action, pending] = useActionState<CalendarKeyState, FormData>(createCalendarKey, {});
  const [copied, setCopied] = useState(false);
  const url = state.key ? `webcal://${host}/api/calendar/${state.key}.ics` : null;
  return (
    <div className="flex flex-col gap-3 text-sm">
      <form action={action} className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
        <label className="flex flex-col gap-1.5"><span className="text-xs font-medium text-ink-2">Label</span>
          <input name="label" className="input" defaultValue="iPhone" maxLength={60} /></label>
        <button className="btn btn-primary" type="submit" disabled={pending}><CalendarPlus size={15} aria-hidden /> {pending ? "Making…" : "Make feed URL"}</button>
      </form>
      {state.error ? <p className="chip chip-bad">{state.error}</p> : null}
      {url ? (
        <div className="flex flex-col gap-2">
          <p className="text-ink-2"><b>Shown once.</b> On the iPhone: tap Subscribe below, or Settings → Apps → Calendar → Calendar Accounts → Add Account → Other → Add Subscribed Calendar, and paste it.</p>
          <pre className="overflow-x-auto whitespace-pre-wrap break-all rounded-lg border border-[var(--border)] bg-[var(--muted-bg)] p-3 font-mono text-xs">{url}</pre>
          <div className="flex flex-wrap gap-2">
            <a className="btn" href={url}><CalendarPlus size={15} aria-hidden /> Subscribe</a>
            <button type="button" className="btn" onClick={() => { navigator.clipboard?.writeText(url).then(() => setCopied(true), () => setCopied(false)); }}>
              <Copy size={15} aria-hidden /> {copied ? "Copied" : "Copy URL"}</button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
