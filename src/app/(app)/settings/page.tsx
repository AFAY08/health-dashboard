import { deleteLiftGoal, saveLiftGoal, updateGoals } from "../coach/actions";
import { Banner, Card, Empty, Notice, PageHeader } from "@/components/ui";
import { SectionTabs } from "@/components/section-tabs";
import { failedReads } from "@/lib/queries/read";
import { coachContext, coachRawCached } from "@/lib/queries/coach";
import { goalSuggestions } from "@/lib/coach/goal-suggest";
import { parseSchedule } from "@/lib/coach/detectors/util";
import { bedtimeTargetMin } from "@/lib/sleep";
import { bedtimeTarget } from "@/lib/tonight";
import { requireOwner } from "@/lib/supabase/server";
import { SubmitButton } from "@/components/submit-button";

const GOALS: [string, string][] = [["lean_bulk", "Lean bulk (maingain)"], ["strength", "Strength focus"], ["recomp", "Recomp"], ["maintain", "Maintain"], ["cut", "Cut"]];

/** Settings > Goals: what the coach steers toward, and the diet app's plan as typed here (the coach reads it, never overrides it). */
export default async function GoalsPage({ searchParams }: PageProps<"/settings">) {
  const sp = await searchParams;
  const { supabase } = await requireOwner();
  const [goalsRead, c, raw] = await Promise.all([supabase.from("coach_goals").select("*").maybeSingle(), coachContext(supabase), coachRawCached(supabase)]);
  // Goal suggestions (ADR-061): up to 2 lift goals likely by a date, from the lift's trend and spread; the owner taps to add.
  const suggest = goalSuggestions({ lifts: c.lifts, goals: raw.liftGoals, today: c.today, program: raw.program,
    schedule: parseSchedule(raw.schedule, [...new Set(raw.program.map((p) => p.day_name))]) });
  const g = goalsRead.data;
  // One bedtime target (ADR-067): while a bedtime commitment runs, it is the target everywhere; say so beside the box.
  const bedNow = bedtimeTarget(g?.bedtime_target ? String(g.bedtime_target) : null, raw.commitments, c.today);
  // An empty form saved would blank the real goals and diet plan: no form when they couldn't be read.
  const unreadable = failedReads("settings goals", { goals: goalsRead }).length > 0;
  const exercises = [...new Set([...c.lifts.map((l) => l.exercise)])].sort();
  const liftGoals = c.lifts.filter((l) => l.goal);
  const field = "flex flex-col gap-1.5";
  const label = "text-xs font-medium text-ink-2";

  return (
    <main className="flex flex-col gap-5">
      <PageHeader eyebrow="Settings" title="Goals"
        subtitle="Your diet app sets calories and macros; copy its plan here when it changes."
        tabs={<SectionTabs current="/settings" />} />
      {sp.saved ? <Notice>Saved.</Notice> : null}
      {sp.error ? <p className="chip chip-bad">{String(sp.error)}</p> : null}

      {/* One form, two cards: what the coach steers toward, and the diet app's plan. */}
      {unreadable ? <Banner>Couldn&apos;t load your goals, so they can&apos;t be edited right now. Reload the page to try again.</Banner> : (
      <form action={updateGoals} className="grid items-start gap-5 lg:grid-cols-2">
        <Card title="Targets" subtitle="What the coach steers toward">
          <div className="grid gap-4 text-sm sm:grid-cols-2">
            <label className={field}><span className={label}>Goal</span>
              <select name="goal" defaultValue={g?.goal ?? "lean_bulk"} className="input">{GOALS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
            <label className={field}><span className={label}>Focus (one line)</span>
              <input name="focus" defaultValue={g?.focus ?? ""} maxLength={200} className="input" /></label>
            <label className={field}><span className={label}>Target gain (lb/week, from diet app)</span>
              <input name="weekly_gain_lb" type="number" step="0.05" defaultValue={g?.weekly_gain_lb ?? ""} className="input" /></label>
            <label className={field}><span className={label}>Target rate (% bodyweight/week)</span>
              <input name="weekly_rate_pct" type="number" step="0.05" defaultValue={g?.weekly_rate_pct ?? ""} className="input" /></label>
            <label className={field}><span className={label}>Sleep target (hours)</span>
              <input name="sleep_target_hr" type="number" step="0.25" defaultValue={g?.sleep_target_hr ?? ""} className="input" /></label>
            <label className={field}><span className={label}>Bedtime target</span>
              <input name="bedtime_target" type="time" defaultValue={g?.bedtime_target ? String(g.bedtime_target).slice(0, 5) : ""} className="input" />
              {g?.bedtime_target && bedtimeTargetMin(String(g.bedtime_target)) === null
                ? <span className="text-xs text-[var(--warn)]">This is {String(g.bedtime_target).slice(0, 5)} in the daytime, so the coach ignores it. Midnight is 12:00 AM.</span> : null}
              {bedNow?.source === "commitment" ? <span className="text-xs text-ink-3">Your commitment ({bedNow.time}) is the target while it runs.</span> : null}</label>
            <label className={field}><span className={label}>Steps target (optional)</span>
              <input name="steps_target" type="number" step="500" defaultValue={g?.steps_target ?? ""} className="input" /></label>
          </div>
        </Card>
        <Card title="Diet plan" subtitle="Copied from your diet app; the coach reads it, never overrides it">
            <fieldset className="grid gap-4 text-sm sm:grid-cols-2">
              <legend className="sr-only">Diet plan (from your diet app)</legend>
              <label className={field}><span className={label}>Calories (kcal/day)</span>
                <input name="kcal_target" type="number" inputMode="numeric" min="800" max="8000" step="1" defaultValue={g?.kcal_target ?? ""} className="input" /></label>
              <label className={field}><span className={label}>Protein (g/day)</span>
                <input name="protein_target_g" type="number" inputMode="numeric" min="0" max="600" step="1" defaultValue={g?.protein_target_g ?? ""} className="input" /></label>
              <label className={field}><span className={label}>Carbs (g/day)</span>
                <input name="carbs_target_g" type="number" inputMode="numeric" min="0" max="1500" step="1" defaultValue={g?.carbs_target_g ?? ""} className="input" /></label>
              <label className={field}><span className={label}>Fat (g/day)</span>
                <input name="fat_target_g" type="number" inputMode="numeric" min="0" max="500" step="1" defaultValue={g?.fat_target_g ?? ""} className="input" /></label>
              <div className={`${field} sm:col-span-2`}><span className={label}>Water (oz/day, range)</span>
                <div className="flex items-center gap-2">
                  <input name="water_min_oz" aria-label="Water from (oz)" type="number" inputMode="numeric" min="0" max="400" step="1" placeholder="60" defaultValue={g?.water_min_oz ?? ""} className="input w-24" />
                  <span className="text-ink-2">to</span>
                  <input name="water_max_oz" aria-label="Water to (oz)" type="number" inputMode="numeric" min="0" max="400" step="1" placeholder="120" defaultValue={g?.water_max_oz ?? ""} className="input w-24" />
                  <span className="text-ink-2">oz</span>
                </div></div>
            </fieldset>
        </Card>
        <div className="lg:col-span-2"><SubmitButton className="btn btn-primary w-full sm:w-auto">Save goals</SubmitButton></div>
      </form>
      )}

      <div className="grid items-start gap-5 lg:grid-cols-2">

        <Card title="Lift goals" subtitle="Optional. Weight jumps needed against the lift's days left on your split.">
          {liftGoals.length ? (
            <ul className="mb-5 flex flex-col divide-y divide-[var(--border)] text-sm">
              {liftGoals.map((l) => (
                <li key={l.exercise} className="flex flex-wrap items-center justify-between gap-2 py-2.5 first:pt-0">
                  <span><span className="font-semibold">{l.exercise}</span> <span className="text-ink-2">{l.goal!.target_weight} × {l.goal!.target_reps}</span>
                    <span className={`block text-xs ${c.goalPace.goals.find((g) => g.exercise === l.exercise)?.feasible === false ? "text-[var(--bad)]" : "text-ink-3"}`}>{c.goalPace.goals.find((g) => g.exercise === l.exercise)?.line ?? `${l.goal!.remaining} e1RM to go`}</span></span>
                  <form action={deleteLiftGoal}><input type="hidden" name="exercise" value={l.exercise} /><SubmitButton className="btn btn-ghost !py-1.5">Remove</SubmitButton></form>
                </li>
              ))}
            </ul>
          ) : <div className="mb-5"><Empty>No lift goals yet.</Empty></div>}
          <div className="mb-5 flex flex-col gap-2 text-sm">
            <p className="text-xs font-medium text-ink-2">Suggested from your rate</p>
            {suggest.offers.length ? suggest.offers.map((o) => (
              <form key={o.exercise} action={saveLiftGoal} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border)] px-3 py-2">
                <input type="hidden" name="exercise" value={o.exercise} /><input type="hidden" name="target_weight" value={o.weight} />
                <input type="hidden" name="target_reps" value={o.reps} /><input type="hidden" name="by_date" value={o.byDate} />
                <span>{o.line}</span><SubmitButton className="btn !py-1.5">Add</SubmitButton>
              </form>
            )) : <p className="text-ink-3">{suggest.waiting}</p>}
          </div>
          <form action={saveLiftGoal} className="grid gap-3 text-sm sm:grid-cols-2">
            <label className={field}><span className={label}>Exercise</span>
              <select name="exercise" className="input" required defaultValue=""><option value="">Choose</option>{exercises.map((e) => <option key={e}>{e}</option>)}</select></label>
            <label className={field}><span className={label}>By (optional)</span><input name="by_date" type="date" className="input" /></label>
            <label className={field}><span className={label}>Weight (lb)</span><input name="target_weight" type="number" inputMode="decimal" step="any" min="1" required className="input" /></label>
            <label className={field}><span className={label}>Reps</span><input name="target_reps" type="number" min="1" max="30" defaultValue={5} className="input" /></label>
            <div className="sm:col-span-2"><SubmitButton className="btn">Add lift goal</SubmitButton></div>
          </form>
        </Card>
      </div>
    </main>
  );
}
