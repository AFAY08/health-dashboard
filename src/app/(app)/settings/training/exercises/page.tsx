import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { Banner, Card, Empty, Notice, PageHeader, Tabs } from "@/components/ui";
import { SectionTabs } from "@/components/section-tabs";
import { fmtDateTime } from "@/lib/format";
import { TRAINING_TABS } from "@/lib/nav";
import { loadExerciseNotes } from "@/lib/queries/exercises";
import { requireOwner } from "@/lib/supabase/server";
import { saveExerciseNotes, saveHomeMachines } from "./actions";
import { failedReads } from "@/lib/queries/read";
import { parseGymState } from "@/lib/gym-units";
import { SubmitButton } from "@/components/submit-button";

const HERE = "/settings/training/exercises";

/**
 * Settings > Training program > Exercises: each program exercise, with the owner's plain-text note
 * on how they do it (cues, grip, depth, tempo). The logger shows it folded; the coach reads it.
 */
export default async function ExercisesPage({ searchParams }: PageProps<"/settings/training/exercises">) {
  const sp = await searchParams;
  const { supabase } = await requireOwner();
  const [rows, gymRead] = await Promise.all([loadExerciseNotes(supabase), supabase.rpc("gym_state")]);
  // The checkbox per exercise (ADR-096); a failed read hides the form rather than show every box unticked.
  const gym = failedReads("exercises gym", { gym: gymRead }).length ? null : parseGymState(gymRead.data);
  const pick = typeof sp.exercise === "string" ? rows.find((r) => r.name === sp.exercise) ?? null : null;
  const error = typeof sp.error === "string" ? sp.error : null;

  return (
    <main className="flex flex-col gap-4">
      <PageHeader tabs={<SectionTabs current="/settings/training/program" />} eyebrow="Settings" title="Training program"
        subtitle="How you do each exercise, in your words, and which ones use a different machine at home." />
      <Tabs items={TRAINING_TABS} current={HERE} label="Training program" />
      {error ? <Banner>{error}</Banner> : null}
      {sp.saved ? <Notice>Saved. The coach reads it from the next morning run.</Notice> : null}

      <div className="grid items-start gap-4 lg:grid-cols-5">
        <Card id="machines" className="lg:col-span-5" title="Different machine at home"
          subtitle="Ticked lifts convert between your home and college numbers. Leave barbell and dumbbell lifts unticked.">
          {!rows.length ? <Empty>No program yet.</Empty> : !gym ? <p className="text-sm text-[var(--bad)]">Couldn&apos;t read these. Reload to try again.</p> : (
            <form action={saveHomeMachines} className="flex flex-col gap-3 text-sm">
              <div className="grid gap-x-4 sm:grid-cols-2 lg:grid-cols-3">
                {rows.map((r) => (
                  <label key={r.name} className="flex items-center gap-2 py-1.5">
                    <input type="hidden" name="names" value={r.name} />
                    <input type="checkbox" name="differs" value={r.name} defaultChecked={gym.lifts[r.name]?.differs ?? false} />
                    <span>{r.name}</span>
                  </label>
                ))}
              </div>
              <div className="flex items-center gap-3">
                <SubmitButton className="btn btn-primary">Save</SubmitButton>
                {typeof sp.machines === "string" ? <span className="text-[var(--good)]">Saved{Number(sp.machines) ? ` (${sp.machines} changed)` : ""}.</span> : null}
              </div>
            </form>
          )}
        </Card>
        <Card className="lg:col-span-2" title="Exercises" subtitle="From the current program">
          {!rows.length ? <Empty>No program yet.</Empty> : (
            <ul className="flex flex-col divide-y divide-[var(--border)]">
              {rows.map((r) => (
                <li key={r.name}>
                  <Link href={`${HERE}?exercise=${encodeURIComponent(r.name)}`}
                    className={`flex items-center gap-3 py-2.5 text-sm hover:text-[var(--accent-ink)] ${pick?.name === r.name ? "font-semibold text-[var(--accent-ink)]" : ""}`}>
                    <span className="flex-1">{r.name}<span className="block text-xs font-normal text-ink-3">{r.days.join(", ")}</span></span>
                    {r.how_i_do_it ? <span className="chip chip-complete">noted</span> : <span className="text-xs text-ink-3">no note</span>}
                    <ChevronRight className="h-4 w-4 text-ink-3" aria-hidden />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card className={`lg:col-span-3 ${pick ? "max-lg:order-first" : ""}`} title={pick ? pick.name : "Pick an exercise"}
          subtitle={pick?.how_updated_at ? `Updated ${fmtDateTime(pick.how_updated_at)}` : pick ? "No note yet" : undefined}>
          {pick ? (
            <form action={saveExerciseNotes} className="flex flex-col gap-3" key={pick.name}>
              <input type="hidden" name="name" value={pick.name} />
              <label className="flex flex-col gap-1 text-sm font-semibold">How I do it
                <textarea name="how_i_do_it" rows={8} maxLength={4000} defaultValue={pick.how_i_do_it ?? ""} className="input text-base font-normal"
                  placeholder="Grip, stance, range, tempo, cues, what you feel and where." />
              </label>
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" name="technique_change" className="mt-1" />
                <span>Real technique change (new baseline)<span className="block text-xs text-ink-3">Tick only when you now do it differently, not for rewording.</span></span>
              </label>
              <SubmitButton className="btn btn-primary self-start">Save</SubmitButton>
            </form>
          ) : <Empty>Choose one on the left.</Empty>}
        </Card>
      </div>
    </main>
  );
}
