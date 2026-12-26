import Link from "next/link";
import { PageHeader, Tabs } from "@/components/ui";
import { SectionTabs } from "@/components/section-tabs";
import { TRAINING_TABS } from "@/lib/nav";
import { fmtDay } from "@/lib/format";
import { localToday } from "@/lib/time";
import { requireOwner } from "@/lib/supabase/server";
import { SubmitButton } from "@/components/submit-button";
import {
  askQuestion, confirmCredit, deleteAction, deleteCredit, deleteMovementEvent,
  endVolumeChange, logMovementEvent, saveAction, saveCredit, startVolumeChange,
} from "@/app/(app)/analysis/training/actions";

const KIND_LABEL: Record<string, string> = {
  form_reset: "Form reset (new baseline + grooved count restarts)",
  setup_change: "Setup change (new best; grooved count kept)",
  range_change: "Range change (new baseline + grooved count restarts)",
};

export default async function TrainingSetupPage() {
  const { supabase } = await requireOwner();
  const [questions, credits, muscles, actions, exActions, events, changes, program] = await Promise.all([
    supabase.from("limiter_questions").select("*").eq("status", "open").order("asked_at"),
    supabase.from("exercise_muscle_credits").select("*").order("exercise").order("credit", { ascending: false }),
    supabase.from("muscles").select("muscle, display_name").order("sort"),
    supabase.from("actions").select("action, display_name, muscle").order("sort"),
    supabase.from("exercise_actions").select("*").order("exercise"),
    supabase.from("movement_events").select("*").order("day", { ascending: false }).limit(30),
    supabase.from("volume_changes").select("*").order("started_on", { ascending: false }).limit(30),
    supabase.rpc("v7_program_as_of", { p_as_of: null }),
  ]);
  const prog = (program.data ?? []) as { day_name: string; exercise: string; sets: number }[];
  const exercises = [...new Set([...prog.map((p) => p.exercise), ...(credits.data ?? []).map((c) => c.exercise as string)])].sort();
  const dayTypes = [...new Set(prog.map((p) => p.day_name))];
  const byExercise = new Map<string, typeof credits.data>();
  (credits.data ?? []).forEach((c) => byExercise.set(c.exercise, [...(byExercise.get(c.exercise) ?? []), c]));
  const muscleName = new Map((muscles.data ?? []).map((m) => [m.muscle, m.display_name]));
  const actionName = new Map((actions.data ?? []).map((a) => [a.action, a.display_name]));
  const today = localToday();

  const muscleSelect = ({ name = "muscle", optional = false }: { name?: string; optional?: boolean } = {}) => (
    <select name={name} className="input" required={!optional} defaultValue="" aria-label={optional ? "Muscle (optional)" : "Muscle"}>
      <option value="">{optional ? "Muscle (optional)" : "Muscle"}</option>
      {(muscles.data ?? []).map((m) => <option key={m.muscle} value={m.muscle}>{m.display_name}</option>)}
    </select>
  );
  const exerciseSelect = () => (
    <select name="exercise" className="input" required defaultValue="" aria-label="Exercise">
      <option value="">Exercise</option>
      {exercises.map((e) => <option key={e}>{e}</option>)}
    </select>
  );
  const daySelect = ({ allowAll = false }: { allowAll?: boolean } = {}) => (
    <select name="day_name" className="input" required={!allowAll} defaultValue="" aria-label="Day type">
      <option value="">{allowAll ? "All day types" : "Day type"}</option>
      {dayTypes.map((d) => <option key={d}>{d}</option>)}
    </select>
  );

  return (
    <main className="flex flex-col gap-6">
      <PageHeader tabs={<SectionTabs current="/settings/training/program" />} eyebrow="Settings" title="Training program"
        subtitle="Ledger, limiter questions, form resets and probes." />
      <Tabs items={TRAINING_TABS} current="/settings/training" label="Training program" />

      <section className="card">
        <h2 className="card-title">Limiter questions</h2>
        <p className="card-sub mb-3">Part 4: ask, don&apos;t guess. Answer over your next sessions; the next analysis reads the answers.</p>
        <p className="text-sm text-ink-2">{questions.data?.length ? <>{questions.data.length} open. Answer them in the <Link className="text-[var(--accent-ink)] hover:underline" href="/#checkin">Today check-in</Link>, with the coach&apos;s other questions.</> : "No open questions."}</p>
        <form action={askQuestion} className="mt-3 flex flex-wrap gap-2 text-sm">
          {exerciseSelect()}{muscleSelect({ optional: true })}
          <input name="question" required className="input min-w-0 flex-1" placeholder="Add a question to track" aria-label="Question to track" />
          <SubmitButton className="btn">Add</SubmitButton>
        </form>
      </section>

      <section className="card">
        <h2 className="card-title">Muscle credits (Part 4 ledger)</h2>
        <p className="card-sub mb-3">Limiter and co-limiters count 1. Passengers count 0, 0.5 or 0.75 against an isolation set; under the 1/3 floor is 0. Confirm what you&apos;ve checked in the gym.</p>
        <div className="mt-2 flex flex-col gap-3">
          {[...byExercise.entries()].map(([exercise, rows]) => (
            <div key={exercise}>
              <div className="text-sm font-medium">{exercise}{prog.some((p) => p.exercise === exercise) ? "" : <span className="text-xs text-ink-2"> (not in current program)</span>}</div>
              <div className="table-wrap"><table className="data mt-1">
                <tbody>
                  {(rows ?? []).map((c) => (
                    <tr key={c.muscle}>
                      <td className="w-40">{muscleName.get(c.muscle)}</td>
                      <td className="w-32">{c.role.replace("_", "-")}</td>
                      <td className="num w-16">{c.credit}</td>
                      <td>{c.status === "confirmed" ? <span className="chip chip-complete">confirmed</span> : <span className="chip chip-incomplete">provisional</span>}
                        <span className="ml-2 text-xs text-ink-2">{c.source}{c.note ? ` · ${c.note}` : ""}</span></td>
                      <td className="text-right">
                        {c.status !== "confirmed" ? (
                          <form action={confirmCredit} className="inline">
                            <input type="hidden" name="exercise" value={c.exercise} /><input type="hidden" name="muscle" value={c.muscle} />
                            <SubmitButton className="btn">Confirm</SubmitButton>
                          </form>
                        ) : null}
                        <form action={deleteCredit} className="ml-1 inline">
                          <input type="hidden" name="exercise" value={c.exercise} /><input type="hidden" name="muscle" value={c.muscle} />
                          <SubmitButton className="btn">Remove</SubmitButton>
                        </form>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table></div>
            </div>
          ))}
        </div>
        <form action={saveCredit} className="mt-3 flex flex-wrap gap-2 text-sm">
          {exerciseSelect()}{muscleSelect()}
          <select name="role" className="input" defaultValue="passenger" aria-label="Role">
            <option value="limiter">Limiter (1)</option><option value="co_limiter">Co-limiter (1)</option><option value="passenger">Passenger</option>
          </select>
          <select name="credit" className="input" defaultValue="0.5" aria-label="Credit">
            <option value="0">0 (under the floor)</option><option value="0.5">0.5</option><option value="0.75">0.75</option>
          </select>
          <select name="status" className="input" defaultValue="confirmed" aria-label="Status">
            <option value="confirmed">Confirmed</option><option value="provisional">Provisional</option>
          </select>
          <input name="note" className="input min-w-0 flex-1 basis-40" placeholder="Note (optional)" aria-label="Note (optional)" />
          <SubmitButton className="btn btn-primary">Save</SubmitButton>
        </form>
      </section>

      <section className="card">
        <h2 className="card-title">Which action each exercise loads (Q1)</h2>
        <div className="table-wrap"><table className="data mt-2">
          <tbody>
            {(exActions.data ?? []).map((a) => (
              <tr key={`${a.exercise}-${a.action}`}>
                <td>{a.exercise}</td><td>{actionName.get(a.action)}</td>
                <td>{a.status === "confirmed" ? <span className="chip chip-complete">confirmed</span> : <span className="chip chip-incomplete">provisional</span>}</td>
                <td className="text-right">
                  {a.status !== "confirmed" ? (
                    <form action={saveAction} className="inline">
                      <input type="hidden" name="exercise" value={a.exercise} /><input type="hidden" name="action" value={a.action} />
                      <SubmitButton className="btn">Confirm</SubmitButton>
                    </form>
                  ) : null}
                  <form action={deleteAction} className="ml-1 inline">
                    <input type="hidden" name="exercise" value={a.exercise} /><input type="hidden" name="action" value={a.action} />
                    <SubmitButton className="btn">Remove</SubmitButton>
                  </form>
                </td>
              </tr>
            ))}
          </tbody>
        </table></div>
        <form action={saveAction} className="mt-3 flex flex-wrap gap-2 text-sm">
          {exerciseSelect()}
          <select name="action" className="input" required defaultValue="" aria-label="Action">
            <option value="">Action</option>
            {(actions.data ?? []).map((a) => <option key={a.action} value={a.action}>{muscleName.get(a.muscle)}: {a.display_name}</option>)}
          </select>
          <SubmitButton className="btn btn-primary">Add</SubmitButton>
        </form>
      </section>

      <section className="card">
        <h2 className="card-title">Movement changes</h2>
        <p className="card-sub mb-3">Part 6: a form reset is a new baseline, not a regression. An order change restarts nothing (ADR-095).</p>
        <form action={logMovementEvent} className="mt-2 flex flex-wrap gap-2 text-sm">
          <input type="date" name="day" defaultValue={today} max={today} className="input" required aria-label="Day" />
          {daySelect({ allowAll: true })}{exerciseSelect()}
          <select name="kind" className="input" required defaultValue="form_reset" aria-label="What changed">
            {Object.entries(KIND_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
          <input name="note" className="input min-w-0 flex-1" placeholder="What changed" aria-label="Note" />
          <SubmitButton className="btn btn-primary">Log</SubmitButton>
        </form>
        <div className="table-wrap"><table className="data mt-3">
          <tbody>
            {(events.data ?? []).map((e) => (
              <tr key={e.id}>
                <td>{fmtDay(e.day)}</td><td>{e.exercise}{e.day_name ? ` (${e.day_name})` : ""}</td>
                <td>{KIND_LABEL[e.kind]?.split(" (")[0] ?? e.kind}</td><td className="text-ink-2">{e.note ?? ""}</td>
                <td className="text-right">
                  <form action={deleteMovementEvent}><input type="hidden" name="id" value={e.id} /><SubmitButton className="btn">Delete</SubmitButton></form>
                </td>
              </tr>
            ))}
          </tbody>
        </table></div>
      </section>

      <section className="card">
        <h2 className="card-title">Volume changes (Part 5)</h2>
        <p className="card-sub mb-3">Probe: +1 working set on one movement for one muscle, held 4 exposures. One per day type at a time. MRV cut: −1 set; no new probe on that muscle for 6 exposures.</p>
        <form action={startVolumeChange} className="mt-2 flex flex-wrap gap-2 text-sm">
          <select name="kind" className="input" defaultValue="probe" aria-label="Probe or MRV cut"><option value="probe">Start probe</option><option value="mrv_cut">Log MRV cut</option></select>
          {muscleSelect()}{daySelect()}{exerciseSelect()}
          <input type="date" name="started_on" defaultValue={today} className="input" required aria-label="Started on" />
          <input type="number" name="sets_before" min="0" max="20" className="input w-32" placeholder="Sets before" required aria-label="Sets before" />
          <input type="number" name="sets_after" min="0" max="20" className="input w-32" placeholder="Sets after" required aria-label="Sets after" />
          <SubmitButton className="btn btn-primary">Save</SubmitButton>
        </form>
        <div className="table-wrap"><table className="data mt-3">
          <thead><tr><th>Started</th><th>Change</th><th>Muscle</th><th>Movement</th><th>Status</th><th></th></tr></thead>
          <tbody>
            {(changes.data ?? []).map((c) => (
              <tr key={c.id}>
                <td>{fmtDay(c.started_on)}</td><td>{c.kind === "probe" ? "Probe" : "MRV cut"} {c.sets_before}→{c.sets_after}</td>
                <td>{muscleName.get(c.muscle)}</td><td>{c.exercise} ({c.day_name})</td>
                <td>{c.status}{c.outcome ? <span className="text-xs text-ink-2"> · {c.outcome}</span> : null}</td>
                <td className="text-right">
                  {c.status === "active" ? (
                    <form action={endVolumeChange} className="flex flex-wrap justify-end gap-1">
                      <input type="hidden" name="id" value={c.id} />
                      <input name="outcome" className="input w-40" placeholder="What happened" />
                      <SubmitButton className="btn" name="status" value="kept">Kept (new baseline)</SubmitButton>
                      <SubmitButton className="btn" name="status" value="removed">Removed (MRV)</SubmitButton>
                    </form>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table></div>
      </section>
    </main>
  );
}
