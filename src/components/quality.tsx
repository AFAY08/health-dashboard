/**
 * Data quality UI: flags (lifter and coach), the coach's action log with Undo, proposed corrections.
 * Server components; mutations in app/(app)/coach/actions.ts.
 */
import { Flag } from "lucide-react";
import { clearFlag, flagData } from "@/app/(app)/coach/actions";
import type { DataFlag } from "@/lib/coach/types";
import { fmtDay } from "@/lib/format";
import { SubmitButton } from "@/components/submit-button";

export const FLAG_KIND_LABEL: Record<string, string> = {
  different_gym: "Different gym", different_equipment: "Different equipment", estimated_load: "Estimated loads",
  form_change: "Form change", partial_log: "Partial log", device_error: "Device error", bad_reading: "Bad reading", typo: "Typo", other: "Other",
};
export const EFFECT_LABEL = { not_comparable: "Not comparable", exclude: "Excluded" } as const;

/** One-line description of what a flag covers. */
export function flagTarget(f: Pick<DataFlag, "scope" | "exercise" | "set_no" | "day" | "metric">, sessionLabel?: string) {
  switch (f.scope) {
    case "session": return sessionLabel ?? "Whole session";
    case "exercise": return `${f.exercise}${sessionLabel ? ` (${sessionLabel})` : ""}`;
    case "set": return `${f.exercise} set ${f.set_no}`;
    case "metric": return `${f.metric?.replace(/_/g, " ")} on ${f.day ? fmtDay(f.day) : ""}`;
    case "sleep": return `Sleep, night ending ${f.day ? fmtDay(f.day) : ""}`;
    case "day": return `All health data on ${f.day ? fmtDay(f.day) : ""}`;
  }
}

export function FlagChip({ kind }: { kind: string }) {
  return <span className="chip chip-incomplete"><Flag className="h-3 w-3" aria-hidden /> {FLAG_KIND_LABEL[kind] ?? kind}</span>;
}

export function FlagList({ flags, labelFor, empty = "No flags." }: { flags: DataFlag[]; labelFor?: (f: DataFlag) => string | undefined; empty?: string }) {
  if (!flags.length) return <p className="text-sm text-ink-2">{empty}</p>;
  return (
    <ul className="flex flex-col gap-2">
      {flags.map((f) => (
        <li key={f.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line px-3 py-2 text-sm">
          <span className="flex min-w-0 flex-wrap items-center gap-2">
            <FlagChip kind={f.kind} />
            <span className="font-medium">{flagTarget(f, labelFor?.(f))}</span>
            <span className="text-xs text-ink-3">{EFFECT_LABEL[f.effect]} · by {f.source}{f.note ? ` · ${f.note}` : ""}</span>
          </span>
          <form action={clearFlag}><input type="hidden" name="id" value={f.id} /><SubmitButton className="btn btn-ghost !py-1 text-xs">Clear</SubmitButton></form>
        </li>
      ))}
    </ul>
  );
}

/** targets: value = "session:<id>" | "exercise:<id>:<name>" | "metric:<day>:<metric>" | "sleep:<day>" | "day:<day>" */
export function FlagForm({ targets, back }: { targets: { value: string; label: string }[]; back: string }) {
  return (
    <form action={flagData} className="grid gap-2 text-sm sm:grid-cols-2">
      <input type="hidden" name="back" value={back} />
      <select name="target" className="input sm:col-span-2" required defaultValue="" aria-label="What to flag">
        <option value="">What&apos;s off?</option>
        {targets.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
      </select>
      <select name="kind" className="input" required defaultValue="" aria-label="Why">
        <option value="">Why?</option>
        {Object.entries(FLAG_KIND_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
      <select name="effect" className="input" defaultValue="not_comparable" aria-label="How to treat it">
        <option value="not_comparable">Keep, but don&apos;t compare</option>
        <option value="exclude">Exclude (bad data)</option>
      </select>
      <input name="note" maxLength={500} placeholder="Note (e.g. guessed the cable stack)" className="input sm:col-span-2" />
      <div className="sm:col-span-2"><SubmitButton className="btn"><Flag className="h-3.5 w-3.5" /> Flag it</SubmitButton></div>
    </form>
  );
}
