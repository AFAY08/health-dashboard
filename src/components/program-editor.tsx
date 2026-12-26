"use client";

/**
 * Edit the training program: day types, exercises in order, sets, warmups, one side at a time,
 * setup. Saving makes a new program version (old ones never change). An edited setup shows a small
 * "real change" box: checked, it's logged as a setup change and v7 starts a new baseline.
 */
import { useMemo, useState, useTransition } from "react";
import { ArrowDown, ArrowUp, Plus, X } from "lucide-react";
import { saveProgram } from "@/app/(app)/settings/training/program/actions";
import { changes, type EditDay, type EditExercise, newKey, originalSetup, problems, renames, setupEdits, toSaveInput } from "@/lib/program";

const move = <T,>(l: T[], i: number, d: -1 | 1) => {
  const j = i + d;
  if (j < 0 || j >= l.length) return l;
  const c = [...l];
  [c[i], c[j]] = [c[j], c[i]];
  return c;
};
const int = (v: string) => (v.trim() === "" ? NaN : Number(v));

export function ProgramEditor({ initial, exercises }: { initial: EditDay[]; exercises: { name: string; unilateral: boolean }[] }) {
  const [days, setDays] = useState<EditDay[]>(initial);
  // Setup edits NOT to log as a real change ("day|name"). Default: every edited setup is real.
  const [notReal, setNotReal] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const list = useMemo(() => changes(initial, days), [initial, days]);
  const issues = useMemo(() => problems(days), [days]);
  const edited = setupEdits(initial, days);
  const knownUnilateral = new Map(exercises.map((e) => [e.name, e.unilateral]));

  const setDay = (di: number, f: (d: EditDay) => EditDay) => setDays((l) => l.map((d, i) => (i === di ? f(d) : d)));
  const setEx = (di: number, ei: number, patch: Partial<EditExercise>) =>
    setDay(di, (d) => ({ ...d, exercises: d.exercises.map((e, i) => (i === ei ? { ...e, ...patch } : e)) }));

  const save = () => start(async () => {
    setError(null);
    try {
      const r = await saveProgram({
        days: toSaveInput(days),
        setupChanges: edited.filter((x) => !notReal.has(`${x.day}|${x.name}`)),
        renames: renames(initial, days),
      });
      if (r?.error) setError(r.error);
    } catch (e) {
      // redirect() after a successful save also lands here as a navigation; anything else is a real failure.
      if (e instanceof Error && !/NEXT_REDIRECT/.test(e.message)) setError("Not saved: no connection. Try again.");
      else throw e;
    }
  });

  const field = "input !px-2 !py-1.5 text-base";
  return (
    <div className="flex flex-col gap-4">
      <datalist id="exercise-names">{exercises.map((e) => <option key={e.name} value={e.name} />)}</datalist>
      {days.map((d, di) => (
        <section key={d.key} className="card !p-4">
          <div className="flex items-center gap-2">
            <input aria-label={`Day type ${di + 1} name`} className={`${field} min-w-0 flex-1 font-bold`} value={d.day}
              onChange={(e) => setDay(di, (x) => ({ ...x, day: e.target.value }))} placeholder="Day type (e.g. Anterior)" />
            <button type="button" className="btn btn-ghost !px-1.5" aria-label={`Move ${d.day} up`} onClick={() => setDays((l) => move(l, di, -1))} disabled={di === 0}><ArrowUp className="h-4 w-4" /></button>
            <button type="button" className="btn btn-ghost !px-1.5" aria-label={`Remove ${d.day}`}
              onClick={() => { if (confirm(`Remove ${d.day || "this day type"} and its exercises?`)) setDays((l) => l.filter((_, i) => i !== di)); }}><X className="h-4 w-4" /></button>
          </div>

          <ol className="mt-3 flex flex-col divide-y divide-[var(--border)]">
            {d.exercises.map((e, ei) => {
              const label = `${d.day} ${e.name || `exercise ${ei + 1}`}`;
              const orig = originalSetup(initial, d.day, e.name);
              const setupEdited = orig !== null && orig !== e.setup.trim();
              const key = `${d.day.trim()}|${e.name.trim()}`;
              return (
                <li key={e.key} className="flex flex-col gap-2 py-2.5">
                  <div className="flex items-center gap-2">
                    <span className="w-5 shrink-0 text-sm text-ink-3">{ei + 1}</span>
                    <input aria-label={`${label} name`} list="exercise-names" className={`${field} min-w-0 flex-1`} value={e.name} placeholder="Exercise"
                      onChange={(ev) => {
                        const name = ev.target.value;
                        const u = knownUnilateral.get(name.trim());
                        setEx(di, ei, { name, ...(u === undefined ? {} : { unilateral: u }) });
                      }} />
                    <button type="button" className="btn btn-ghost !px-1.5" aria-label={`Move ${e.name} up`} disabled={ei === 0}
                      onClick={() => setDay(di, (x) => ({ ...x, exercises: move(x.exercises, ei, -1) }))}><ArrowUp className="h-4 w-4" /></button>
                    <button type="button" className="btn btn-ghost !px-1.5" aria-label={`Move ${e.name} down`} disabled={ei === d.exercises.length - 1}
                      onClick={() => setDay(di, (x) => ({ ...x, exercises: move(x.exercises, ei, 1) }))}><ArrowDown className="h-4 w-4" /></button>
                    <button type="button" className="btn btn-ghost !px-1.5" aria-label={`Remove ${e.name}`}
                      onClick={() => setDay(di, (x) => ({ ...x, exercises: x.exercises.filter((_, i) => i !== ei) }))}><X className="h-4 w-4" /></button>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-2 pl-7 text-sm">
                    <label className="flex items-center gap-1.5">Sets
                      <input aria-label={`${label} sets`} type="number" inputMode="numeric" min="1" max="20" className={`${field} w-16`}
                        value={Number.isNaN(e.sets) ? "" : e.sets} onChange={(ev) => setEx(di, ei, { sets: int(ev.target.value) })} />
                    </label>
                    <label className="flex items-center gap-1.5">Warmups
                      <input aria-label={`${label} warmups`} type="number" inputMode="numeric" min="0" max="10" className={`${field} w-16`}
                        value={Number.isNaN(e.warmups) ? "" : e.warmups} onChange={(ev) => setEx(di, ei, { warmups: int(ev.target.value) })} />
                    </label>
                    <label className="flex items-center gap-1.5">
                      <input aria-label={`${label} one side at a time`} type="checkbox" checked={e.unilateral} onChange={(ev) => setEx(di, ei, { unilateral: ev.target.checked })} />
                      One side
                    </label>
                    <input aria-label={`${label} setup`} className={`${field} min-w-0 flex-1 basis-40`} value={e.setup} placeholder="Setup (machine settings)" maxLength={500}
                      onChange={(ev) => setEx(di, ei, { setup: ev.target.value })} />
                  </div>
                  {setupEdited ? (
                    <label className="flex items-center gap-1.5 pl-7 text-xs text-ink-2">
                      <input aria-label={`${label} real setup change`} type="checkbox" checked={!notReal.has(key)}
                        onChange={(ev) => setNotReal((s) => { const c = new Set(s); if (ev.target.checked) c.delete(key); else c.add(key); return c; })} />
                      Real setup change (new baseline). Untick for a typo fix.
                    </label>
                  ) : null}
                </li>
              );
            })}
          </ol>
          <button type="button" className="btn btn-ghost mt-1 !px-2 text-xs"
            onClick={() => setDay(di, (x) => ({ ...x, exercises: [...x.exercises, { key: newKey(), name: "", sets: 2, warmups: 0, unilateral: false, setup: "" }] }))}>
            <Plus className="h-3.5 w-3.5" aria-hidden /> Exercise
          </button>
        </section>
      ))}
      <button type="button" className="btn self-start" onClick={() => setDays((l) => [...l, { key: newKey(), day: "", exercises: [] }])}>
        <Plus className="h-4 w-4" aria-hidden /> Day type
      </button>

      <section className="card !p-4">
        {list.length ? (
          <ul className="mb-3 flex list-disc flex-col gap-1 pl-5 text-sm">{list.map((c) => <li key={c}>{c}</li>)}</ul>
        ) : <p className="mb-3 text-sm text-ink-2">No changes.</p>}
        {issues.length ? <p className="mb-3 text-sm text-[var(--warn)]">{issues[0]}</p> : null}
        {error ? <p className="mb-3 text-sm text-[var(--bad)]" role="alert">{error}</p> : null}
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn btn-primary" onClick={save} disabled={pending || !list.length || !!issues.length}>
            {pending ? "Saving…" : "Save as new version"}
          </button>
          {list.length ? <button type="button" className="btn btn-ghost" onClick={() => { setDays(initial); setNotReal(new Set()); setError(null); }}>Discard</button> : null}
        </div>
      </section>
    </div>
  );
}
