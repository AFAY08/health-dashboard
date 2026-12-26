"use client";

/**
 * The gym view of the workout logger, kept plain (the owner, 2026-12-19, ADR-098): each exercise is its name,
 * the Try line and its working sets. No warmups, rest, notes, workout clock or extra lines. Each set saves
 * itself ~0.9 s after weight, reps and RIR are in, so a dropped connection or a dead phone loses at most the
 * set being typed; Submit at the end saves anything left and finishes the session. What's typed but not
 * saved is kept in localStorage and comes back after a reload. Skip, Swap, the one-time order and
 * "How I do it" sit under each card's More.
 */
import { reloadOnceForStaleBuild } from "@/lib/stale-build";
import { useEffect, useRef, useState, useSyncExternalStore, useTransition } from "react";
import { ArrowDown, ArrowUp, Check, Minus, Plus, X } from "lucide-react";
import { deleteSet, deleteSwapSet, dropSet, finishWorkout, saveSet, saveSwapSet, setSessionOrder, skipExercise, swapExercise, unskipExercise } from "@/app/(app)/log/workout/actions";
import type { LoggedSet, ProgramExercise } from "@/lib/types";
import { type LastTime, numOrNull, rowKey, type RowState, rowState, sessionSets, type SetRow, setRows, submitCheck, swapOf, tryDelta, type TryNext, tryResult, underCap } from "@/lib/workout";
import type { SwapSet } from "@/lib/queries/workout";
import { type GymName } from "@/lib/gym-units";
import { movedByOrder } from "@/lib/order";

interface Draft { weight: string; reps: string; rir: string }

const s = (v: number | null | undefined) => (v === null || v === undefined ? "" : String(v));
const fromSet = (x: LoggedSet): Draft => ({ weight: s(x.weight), reps: s(x.reps), rir: s(x.rir) });
const same = (a: Draft, b: Draft) => a.weight === b.weight && a.reps === b.reps && a.rir === b.rir;

// Browser storage can be missing or throw (private mode, blocked site data): the logger works without it.
const storeKey = (id: string) => `workout-draft:${id}`;
function readDrafts(id: string): Record<string, Draft> {
  try { return JSON.parse(localStorage.getItem(storeKey(id)) ?? "{}") as Record<string, Draft>; } catch { return {}; }
}
function writeDraft(id: string, key: string, d: Draft | null) {
  try {
    const all = readDrafts(id);
    if (d) all[key] = d; else delete all[key];
    if (Object.keys(all).length) localStorage.setItem(storeKey(id), JSON.stringify(all)); else localStorage.removeItem(storeKey(id));
  } catch { /* convenience only */ }
}

type LoggerProps = {
  sessionId: string; exercises: ProgramExercise[]; logged: LoggedSet[]; last: Record<string, LastTime>; finished: boolean;
  /** The coach's Try numbers per exercise (ADR-024); absent = none for this session. */
  tries?: Record<string, TryNext>;
  /** Why a lift has no Try numbers (a baseline to set, a recovery window). */
  noTry?: Record<string, string>;
  /** The program's order for this day type; when it differs from `exercises`, today's order is a one-off (ADR-026). */
  programOrder?: string[];
  muscles?: Record<string, string[]> | null;
  /** The owner's "how I do it" note per exercise. */
  how: Record<string, string>;
  /** Exercises marked skipped in this session, with the reason (or null). */
  skipped: Record<string, string | null>;
  /** Sets done in place of a swapped exercise (ADR-063). */
  swaps?: SwapSet[];
  /** Unfinished sets taken off this session per lift (ADR-097); the program keeps its sets. */
  dropped?: Record<string, number>;
  /** The gym this session is at, and the lifts done for the first time on its machines (ADR-096). */
  sessionGym?: GymName; firstHere?: string[];
};
const noSubscribe = () => () => {};
/** Anchor id for an exercise card (the jump strip links to it). */
const exId = (name: string) => `ex-${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;

/** Rendered in the browser only, so unsaved drafts from localStorage are there from the first frame. */
export function WorkoutLogger(props: LoggerProps) {
  const inBrowser = useSyncExternalStore(noSubscribe, () => true, () => false);
  return inBrowser ? <Logger {...props} /> : <p className="card text-sm text-ink-2">Loading sets…</p>;
}

/** Each row registers itself so Submit can check and save everything left. */
type FlushResult = "clean" | "ok" | "incomplete" | "error";
interface RowHandle { info: () => { exercise: string; label: string; state: RowState; touched: boolean }; flush: () => Promise<FlushResult> }
type Register = (key: string, h: RowHandle) => () => void;

function Logger({ sessionId, exercises: program, logged, last, tries = {}, noTry = {}, programOrder = [], muscles = {}, finished, how, skipped, swaps = [], sessionGym = "college", firstHere = [], dropped = {} }: LoggerProps) {
  // Sets not done (ADR-097): each lift's sets this session, so its rows, the strip and the count leave out
  // the sets taken off. The program keeps its count.
  const working = logged.filter((x) => !x.is_warmup);
  const exercises = program.map((e) => ({ ...e, sets: sessionSets(e.sets, dropped[e.name], working.filter((x) => x.exercise === e.name).length) }));
  const programSets: Record<string, number> = Object.fromEntries(program.map((e) => [e.name, e.sets]));
  const [online, setOnline] = useState(() => (typeof navigator === "undefined" ? true : navigator.onLine));
  useEffect(() => {
    const on = () => setOnline(true), off = () => setOnline(false);
    window.addEventListener("online", on); window.addEventListener("offline", off);
    return () => { window.removeEventListener("online", on); window.removeEventListener("offline", off); };
  }, []);
  const [typed, setTyped] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(Object.keys(readDrafts(sessionId)).map((k) => [k, true])));
  const onTyped = (key: string, on: boolean) => setTyped((t) => (!!t[key] === on ? t : { ...t, [key]: on }));
  const [submitMsg, setSubmitMsg] = useState<string | null>(null);
  const [submitting, startSubmit] = useTransition();
  const rowsRef = useRef(new Map<string, RowHandle>());
  const register: Register = (key, h) => { rowsRef.current.set(key, h); return () => { rowsRef.current.delete(key); }; };

  const unsaved = Object.keys(typed).filter((k) => typed[k]).length;
  const planned = exercises.reduce((n, e) => n + (e.name in skipped ? 0 : e.sets), 0);

  const submit = () => startSubmit(async () => {
    setSubmitMsg(null);
    const handles = [...rowsRef.current.values()];
    const check = submitCheck(exercises.map((e) => e.name), handles.map((h) => h.info()), logged, Object.keys(skipped));
    if (check.incomplete.length) {
      setSubmitMsg(`Finish or clear: ${check.incomplete.join(", ")} (each set needs weight, reps and RIR).`);
      return;
    }
    if (check.untouched.length && !confirm(`${check.untouched.join(", ")}: nothing logged and not marked skipped. Submit anyway?`)) return;
    const results = await Promise.all(handles.map((h) => h.flush()));
    if (results.includes("error")) { setSubmitMsg("Some sets didn't save (no connection?). They're kept here: tap Submit again."); return; }
    const f = new FormData();
    f.set("session_id", sessionId);
    // The Try numbers on screen, saved with the session so the finished view shows the same ones (ADR-054).
    f.set("tries", JSON.stringify(keptTries));
    await finishWorkout(f);
  });

  // Try numbers seen on page load stay put through later re-renders (set saves don't recompute them).
  const [keptTries, setKeptTries] = useState(tries);
  const [prevTries, setPrevTries] = useState(tries);
  if (tries !== prevTries) { setPrevTries(tries); setKeptTries((k) => ({ ...k, ...tries })); }
  const [keptNoTry] = useState(noTry);

  // One-time order for this session (ADR-026): the arrows under each card's More save it right away.
  const names = exercises.map((e) => e.name);
  const oneOff = programOrder.length > 0 && names.join("|") !== programOrder.join("|");
  // The lifts today's order makes not comparable, by the same rule the database flags them (ADR-095).
  const movedNow = oneOff && muscles ? movedByOrder(names, programOrder, muscles) : [];
  const [moving, startMove] = useTransition();
  const [orderMsg, setOrderMsg] = useState<string | null>(null);
  const reorder = (next: string[]) => startMove(async () => {
    setOrderMsg(null);
    const r = await setSessionOrder(sessionId, next);
    if (r.error) setOrderMsg(r.error);
  });
  const moveExercise = (name: string, d: -1 | 1) => {
    const i = names.indexOf(name), j = i + d;
    if (moving || i < 0 || j < 0 || j >= names.length) return;
    const next = [...names]; [next[i], next[j]] = [next[j], next[i]];
    reorder(next);
  };
  const doneOf = (name: string) => working.filter((x) => x.exercise === name).length;

  return (
    <div className="flex flex-col gap-4">
      {exercises.length > 1 ? (
        <nav aria-label="Exercises" className="bar-solid sticky top-[calc(max(0.5rem,env(safe-area-inset-top))+2.75rem+1px)] z-20 -mx-4 border-b px-4 py-2 md:-mx-8 md:px-8 lg:top-3 lg:mx-0 lg:rounded-2xl lg:border lg:px-3">
          <div className="scroll-strip">
            {exercises.map((e) => {
              const done = doneOf(e.name), skippedEx = e.name in skipped;
              return (
                <a key={e.name} href={`#${exId(e.name)}`} className="ex-jump" data-done={!skippedEx && done >= e.sets ? "" : undefined} data-skipped={skippedEx ? "" : undefined}>
                  {e.name} <span className="ml-1 tabular-nums text-ink-3">{skippedEx ? (swapOf(skipped[e.name]) ? "swap" : "skip") : `${done}/${e.sets}`}</span>
                </a>
              );
            })}
          </div>
        </nav>
      ) : null}
      {!finished && oneOff ? (
        <p className="-mb-2 flex flex-wrap items-center gap-2 text-xs text-ink-2">
          <span className="chip">Today&apos;s order</span>
          {movedNow.length ? `${movedNow.length === 2 ? movedNow.join(" and ") : movedNow.join(", ")} won't be compared this session: a lift for the same muscle moved around ${movedNow.length === 1 ? "it" : "them"}.` : "this session only; every lift still counts."}
          <button type="button" className="underline" disabled={moving} onClick={() => reorder(programOrder)}>Back to program order</button>
        </p>
      ) : null}
      {orderMsg ? <p className="text-xs text-[var(--bad)]" role="alert">{orderMsg}</p> : null}
      {exercises.map((ex) => (
        <ExerciseCard key={ex.name} sessionId={sessionId} ex={ex} logged={logged} last={last[ex.name] ?? null} tryNext={keptTries[ex.name] ?? null} noTry={keptTries[ex.name] ? null : keptNoTry[ex.name] ?? null} onTyped={onTyped}
          sessionGym={sessionGym} firstHere={firstHere.includes(ex.name)} programSets={programSets[ex.name] ?? ex.sets} typed={typed}
          onMove={finished ? null : (d: -1 | 1) => moveExercise(ex.name, d)} isFirst={ex.name === names[0]} isLast={ex.name === names.at(-1)}
          how={how[ex.name] ?? null} skipped={ex.name in skipped ? { reason: skipped[ex.name] } : null} swaps={swaps.filter((w) => w.original === ex.name)} finished={finished} register={register} />
      ))}
      {!exercises.length ? <p className="card text-sm text-ink-2">This day type has no exercises in the program.</p> : null}

      <div className="card card-glow flex flex-col gap-3">
        <div className="flex items-center justify-between gap-3 text-sm">
          <div>
            <div className="font-semibold">{working.length} of {planned} sets saved</div>
            {unsaved ? <div className={online ? "text-ink-2" : "text-[var(--warn)]"}>{unsaved} set{unsaved === 1 ? "" : "s"} waiting to save{online ? "" : ": offline, they save when the connection is back"}</div> : null}
          </div>
          {finished ? <span className="chip chip-complete">Submitted</span> : null}
        </div>
        <div className="meter" aria-hidden><span style={{ width: `${planned ? Math.min(100, (working.length / planned) * 100) : 0}%` }} /></div>
        <button className="btn btn-primary w-full !py-3.5 text-base" type="button" onClick={submit} disabled={submitting}>
          {submitting ? <><span className="spinner spinner-sm" aria-hidden /> Saving…</> : finished ? "Submit changes" : "Submit workout"}
        </button>
        {submitMsg ? <p className="text-sm text-[var(--bad)]" role="alert">{submitMsg}</p> : null}
      </div>
    </div>
  );
}

/** A submit button that asks first. */
export function ConfirmSubmit({ confirm: question, className, children }: { confirm: string; className?: string; children: React.ReactNode }) {
  return <button type="submit" className={className} onClick={(e) => { if (!confirm(question)) e.preventDefault(); }}>{children}</button>;
}

function ExerciseCard({ sessionId, ex, logged, last, tryNext, noTry, onTyped, onMove, isFirst, isLast, how, skipped, swaps, finished, register, sessionGym, firstHere, programSets, typed }: {
  sessionId: string; ex: ProgramExercise; logged: LoggedSet[]; last: LastTime | null; tryNext: TryNext | null; noTry: string | null;
  sessionGym: GymName; firstHere: boolean;
  /** `ex.sets` is this session's (ADR-097); the program's count, kept. */
  programSets: number;
  /** Rows with typed values not saved yet (a typed row never comes off). */
  typed: Record<string, boolean>;
  /** Move this exercise up or down for this session only (null on a finished session). */
  onMove: ((d: -1 | 1) => void) | null; isFirst: boolean; isLast: boolean;
  onTyped: (key: string, on: boolean) => void;
  how: string | null; skipped: { reason: string | null } | null; register: Register;
  swaps: SwapSet[]; finished: boolean;
}) {
  const hasSets = logged.some((s) => s.exercise === ex.name && !s.is_warmup);
  const [extra, setExtra] = useState(0);
  const [skipOpen, setSkipOpen] = useState(false);
  const [swapOpen, setSwapOpen] = useState(false);
  const [sub, setSub] = useState("");
  const [reason, setReason] = useState("");
  const [skipMsg, setSkipMsg] = useState<string | null>(null);
  const [skipping, startSkip] = useTransition();
  const [dropMsg, setDropMsg] = useState<string | null>(null);

  const doSkip = (on: boolean) => startSkip(async () => {
    try {
      const r = on ? await skipExercise({ sessionId, exercise: ex.name, reason }) : await unskipExercise({ sessionId, exercise: ex.name });
      if (r.error) { setSkipMsg(r.error); return; }
      setSkipMsg(null); setSkipOpen(false); setReason("");
    } catch (e) { if (!reloadOnceForStaleBuild(e)) setSkipMsg("No connection. Try again."); }
  });

  // Sets not done (ADR-097): take an unfinished set off this session, or put them all back. Never the program.
  const doDrop = (drop: boolean) => startSkip(async () => {
    try {
      const r = await dropSet({ sessionId, exercise: ex.name, drop });
      setDropMsg(r.error ?? null);
    } catch (e) { if (!reloadOnceForStaleBuild(e)) setDropMsg("No connection. Try again."); }
  });

  const doSwap = () => startSkip(async () => {
    try {
      const r = await swapExercise({ sessionId, exercise: ex.name, substitute: sub });
      if (r.error) { setSkipMsg(r.error); return; }
      setSkipMsg(null); setSwapOpen(false); setSub("");
    } catch (e) { if (!reloadOnceForStaleBuild(e)) setSkipMsg("No connection. Try again."); }
  });

  const swappedFor = swapOf(skipped?.reason);
  if (skipped && swappedFor) {
    return <SwapCard sessionId={sessionId} original={ex.name} substitute={swappedFor} sets={swaps} finished={finished}
      undo={swaps.length ? null : () => doSkip(false)} busy={skipping} msg={skipMsg} />;
  }
  if (skipped) {
    return (
      <section id={exId(ex.name)} className="card flex scroll-mt-32 flex-wrap items-center justify-between gap-2 !p-4 opacity-80">
        <div className="min-w-0">
          <h2 className="text-[17px] font-bold">{ex.name} <span className="chip chip-incomplete ml-1 align-middle">Skipped</span></h2>
          {skipped.reason ? <p className="mt-0.5 text-xs text-ink-2">{skipped.reason}</p> : null}
          {skipMsg ? <p className="mt-1 text-xs text-[var(--bad)]" role="alert">{skipMsg}</p> : null}
        </div>
        <button type="button" className="btn btn-ghost !px-2 text-xs" onClick={() => doSkip(false)} disabled={skipping}>Undo skip</button>
      </section>
    );
  }

  // Last session's weight and reps fill each set (the owner, 2026-12-19); first time on this gym's machine
  // (ADR-096): nothing prefilled from the other gym's numbers.
  const base = setRows(ex, logged, firstHere ? null : last);
  const maxWorking = Math.max(0, ...base.map((r) => r.set_no));
  const lastRowBase = base.at(-1);
  const rows: SetRow[] = [...base];
  for (let i = 1; i <= extra && maxWorking + i <= 20; i++) {
    rows.push({ key: rowKey(ex.name, false, maxWorking + i), warmup: false, set_no: maxWorking + i, saved: null,
      prefill: { weight: lastRowBase?.saved?.weight ?? lastRowBase?.prefill.weight ?? null, reps: null, rest_min: null } });
  }
  const lastWork = (last?.sets ?? []).filter((x) => !x.is_warmup);

  const doneWorking = logged.filter((x) => x.exercise === ex.name && !x.is_warmup).length;
  // "− Set" takes the last row off when it was never saved or typed: a row added past the program just goes;
  // a program set comes off this session (at least one set saved, else Skip) and can be put back.
  const lastRow = rows.at(-1);
  const isExtra = !!lastRow && lastRow.set_no > maxWorking;
  const canTakeOff = !finished && !!lastRow && !lastRow.saved && !typed[lastRow.key] && (isExtra || doneWorking > 0);
  const takeOff = () => (isExtra ? setExtra(Math.max(0, extra - 1)) : doDrop(true));
  const notDone = programSets - ex.sets;
  return (
    <section id={exId(ex.name)} className="card scroll-mt-32 !p-4 md:!p-5">
      <h2 className="text-[19px] font-bold leading-tight">{ex.name}</h2>
      <div className="mt-1 text-sm text-ink-2">
        {firstHere ? <>First time on the {sessionGym} machine: work up to your usual RIR.</>
          : tryNext ? <TryLine t={tryNext} exercise={ex.name} logged={logged} lastWork={lastWork} upTo={notDone > 0 ? ex.sets : null} />
          : noTry ? <>No Try: {noTry}</> : null}
      </div>

      <div className={`mt-3 grid ${GRID} px-2 text-[11px] font-semibold uppercase tracking-wide text-ink-3`}>
        <span className="text-center">Set</span><span className="text-center">lb</span><span className="text-center">Reps</span><span className="text-center">RIR</span><span />
      </div>
      <div className="mt-1.5 flex flex-col gap-2">
        {rows.map((r) => <SetLine key={r.key} sessionId={sessionId} exercise={ex.name} row={r} onTyped={onTyped} register={register} />)}
      </div>
      {notDone > 0 ? (
        <p className="mt-2 flex flex-wrap items-center gap-x-2 px-1 text-xs text-ink-2">
          <span>{notDone === 1 ? `Set ${programSets}` : `Sets ${ex.sets + 1}-${programSets}`} not done this session · the program keeps {programSets}</span>
          <button type="button" className="underline" onClick={() => doDrop(false)} disabled={skipping}>Put back</button>
        </p>
      ) : null}
      <div className="mt-3 flex gap-2">
        {maxWorking + extra < 20 ? (
          <button type="button" className="btn flex-1 !border-dashed !bg-transparent !py-2.5 text-ink-2" onClick={() => setExtra(extra + 1)}>
            <Plus className="h-4 w-4" aria-hidden /> Set
          </button>
        ) : null}
        {canTakeOff ? (
          <button type="button" className="btn flex-1 !border-dashed !bg-transparent !py-2.5 text-ink-2" onClick={takeOff} disabled={skipping}
            aria-label={`Didn't do ${ex.name} set ${lastRow.set_no}: take it off this session`}>
            <Minus className="h-4 w-4" aria-hidden /> Set
          </button>
        ) : null}
      </div>
      {dropMsg ? <p className="mt-1 px-1 text-xs text-[var(--bad)]" role="alert">{dropMsg}</p> : null}

      {(!hasSets && !finished) || onMove || how ? (
        <details className="disclosure mt-3" open={skipOpen || swapOpen || undefined}>
          <summary>More</summary>
          <div className="mt-2 flex flex-wrap items-center gap-2 pl-4">
            {!hasSets && !finished && !skipOpen && !swapOpen ? (
              <>
                <button type="button" className="btn btn-ghost !rounded-full !px-3 !py-1.5" onClick={() => setSkipOpen(true)}>Skip</button>
                <button type="button" className="btn btn-ghost !rounded-full !px-3 !py-1.5" onClick={() => setSwapOpen(true)}>Swap</button>
              </>
            ) : null}
            {onMove ? (
              <span className="inline-flex gap-1">
                <button type="button" className="btn btn-ghost !p-2" aria-label={`Do ${ex.name} earlier this session`} disabled={isFirst} onClick={() => onMove(-1)}><ArrowUp className="h-4 w-4" aria-hidden /></button>
                <button type="button" className="btn btn-ghost !p-2" aria-label={`Do ${ex.name} later this session`} disabled={isLast} onClick={() => onMove(1)}><ArrowDown className="h-4 w-4" aria-hidden /></button>
              </span>
            ) : null}
          </div>
          {how ? <p className="mt-2 whitespace-pre-line pl-4 text-sm text-ink"><span className="text-ink-2">How I do it: </span>{how}</p> : null}
          {skipOpen ? (
            <div className="mt-2 flex flex-wrap items-center gap-2 pl-4">
              <input className="input min-w-0 flex-1 text-base" placeholder="Why? (optional)" maxLength={300} value={reason}
                onChange={(e) => setReason(e.target.value)} aria-label={`Why skip ${ex.name}`} />
              <button type="button" className="btn btn-primary" onClick={() => doSkip(true)} disabled={skipping}>Mark skipped</button>
              <button type="button" className="btn btn-ghost" onClick={() => setSkipOpen(false)}>Cancel</button>
            </div>
          ) : null}
          {swapOpen ? (
            <div className="mt-2 flex flex-wrap items-center gap-2 pl-4">
              <input className="input min-w-0 flex-1 text-base" placeholder="Done instead (e.g. DB Press)" maxLength={60} value={sub}
                onChange={(e) => setSub(e.target.value)} aria-label={`Exercise done instead of ${ex.name}`} />
              <button type="button" className="btn btn-primary" onClick={doSwap} disabled={skipping || !sub.trim()}>Swap</button>
              <button type="button" className="btn btn-ghost" onClick={() => setSwapOpen(false)}>Cancel</button>
            </div>
          ) : null}
        </details>
      ) : null}
      {skipMsg ? <p className="mt-1 text-xs text-[var(--bad)]" role="alert">{skipMsg}</p> : null}
    </section>
  );
}

/**
 * "Try: 185-6 | 185-4 · +1 rep" (ADR-024). Once a set is saved its numbers turn green when it met
 * the Try and amber when it fell short (with how many reps), and the line counts the sets met.
 */
function TryLine({ t, exercise, logged, lastWork, upTo }: { t: TryNext; exercise: string; logged: LoggedSet[]; lastWork: LoggedSet[]; upTo: number | null }) {
  const res = tryResult(t, logged, exercise);
  const delta = tryDelta(t, lastWork);
  return (
    <div>
      Try:{" "}
      {t.sets.map((x, k) => {
        const o = res.per[k];
        // A set taken off this session (ADR-097) stays in the line, greyed: the program still has it.
        const off = !o && upTo !== null && k >= upTo;
        const color = off ? "text-ink-3 line-through" : !o ? "text-[var(--accent-ink)]" : o.met ? "text-[var(--good)]" : "text-[var(--warn)]";
        const tip = off ? "Not done this session" : !o ? undefined : o.met ? "Met" : o.cap ? "Under the 1 RIR cap: not met, whatever the reps" : o.short ? `${o.short} short` : `Under the Try's e1RM (${o.off})`;
        return (
          <span key={k}>
            {k ? <span className="text-ink-3"> | </span> : null}
            <span className={`font-semibold tabular-nums ${color}`} title={tip}>
              {Number.isInteger(x.weight) ? x.weight : x.weight.toFixed(1)}-{x.reps}{o?.cap ? <span className="font-normal"> (cap)</span> : o && !o.met && o.short ? <span className="font-normal"> (−{o.short})</span> : null}
            </span>
          </span>
        );
      })}
      {res.done ? <span> · met {res.met} of {res.done}{res.capped ? `, ${res.capped} under the cap` : ""}</span> : delta ? <span> · {delta}</span> : null}
    </div>
  );
}

const AUTOSAVE_MS = 900;
/** Set number, weight, reps, RIR, status: the same columns in the header and every row. */
const GRID = "grid-cols-[2rem_minmax(0,1.25fr)_minmax(0,1fr)_minmax(0,1fr)_2.75rem] gap-x-2";
const EMPTY: Draft = { weight: "", reps: "", rir: "" };

function SetLine({ sessionId, exercise, row, onTyped, register }: {
  sessionId: string; exercise: string; row: SetRow; onTyped: (key: string, on: boolean) => void; register: Register;
}) {
  const saved = row.saved ? fromSet(row.saved) : null;
  // A draft typed before a reload or a dropped connection comes back first; else the saved set; else
  // last time's weight and reps (never RIR).
  const [v, setV] = useState<Draft>(() => {
    const d = readDrafts(sessionId)[row.key];
    if (d && !(saved && same(d, saved))) return { ...EMPTY, ...d };
    if (saved) return saved;
    return { weight: s(row.prefill.weight), reps: s(row.prefill.reps), rir: "" };
  });
  // Only rows the lifter typed in save themselves (a prefilled row isn't a set that was done).
  const [touched, setTouched] = useState(() => !!readDrafts(sessionId)[row.key]);
  // What the database has for this row as far as we know (props refresh a moment after a save).
  const [stored, setStored] = useState<Draft | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [pending, start] = useTransition();

  const base = stored ?? saved;
  const dirty = !base || !same(v, base);
  const state = rowState(v, false);
  const label = `${exercise} set ${row.set_no}`;

  const edit = (k: keyof Draft) => (e: React.ChangeEvent<HTMLInputElement>) => {
    const next = { ...v, [k]: e.target.value };
    setV(next);
    setTouched(true);
    setMsg(null);
    const changed = !base || !same(next, base);
    writeDraft(sessionId, row.key, changed ? next : null);
    onTyped(row.key, changed);
  };

  const doSave = async (): Promise<"ok" | "error"> => {
    setSaving(true);
    try {
      // No rest or note is logged any more (ADR-098); an older set keeps what it had.
      const r = await saveSet({
        sessionId, exercise, warmup: false, setNo: row.set_no,
        weight: numOrNull(v.weight), reps: numOrNull(v.reps), rir: numOrNull(v.rir), restMin: row.saved?.rest_min ?? null, note: row.saved?.note ?? "",
      });
      if (r.error) { setMsg(r.error); return "error"; }
      setStored(v);
      writeDraft(sessionId, row.key, null);
      onTyped(row.key, false);
      return "ok";
    } catch (e) {
      // A deploy while the page was open: the typed set is in the draft, so reload onto the new build.
      if (reloadOnceForStaleBuild(e)) { setMsg("The app was updated: reloading. Your set is kept."); return "error"; }
      setMsg("Not saved: no connection. It's kept here.");
      return "error";
    } finally {
      setSaving(false);
    }
  };

  // Offline queue (ADR-059): a set that failed for want of a connection retries itself when the phone is back online and every 20 s.
  useEffect(() => {
    if (!msg?.startsWith("Not saved: no connection")) return;
    const again = () => { if (navigator.onLine) setMsg(null); };
    window.addEventListener("online", again);
    const t = setInterval(again, 20000);
    return () => { window.removeEventListener("online", again); clearInterval(t); };
  }, [msg]);

  // Latest state for the timers and for Submit (both outlive this render).
  const latest = useRef({ doSave, touched, dirty, state, label, msg });
  useEffect(() => { latest.current = { doSave, touched, dirty, state, label, msg }; });

  // Auto-save: a complete, changed row the lifter typed in saves itself shortly after the last keystroke.
  useEffect(() => {
    if (!touched || !dirty || state !== "ready" || saving || msg) return;
    const t = setTimeout(() => { void latest.current.doSave(); }, AUTOSAVE_MS);
    return () => clearTimeout(t);
  }, [touched, dirty, state, saving, msg, v.weight, v.reps, v.rir]);

  useEffect(() => register(row.key, {
    info: () => ({ exercise, label: latest.current.label, state: latest.current.state, touched: latest.current.touched && latest.current.dirty }),
    flush: async () => {
      const l = latest.current;
      if (!l.touched || !l.dirty || l.state === "empty") return "clean";
      if (l.state === "incomplete") return "incomplete";
      return l.doSave();
    },
  }), [register, row.key, exercise]);

  const remove = () => {
    if (!confirm(`Delete set ${row.set_no} of ${exercise}?`)) return;
    start(async () => {
      try {
        const r = await deleteSet({ sessionId, exercise, warmup: false, setNo: row.set_no });
        if (r.error) { setMsg(r.error); return; }
        writeDraft(sessionId, row.key, null);
        onTyped(row.key, false);
        setV(EMPTY);
        setStored(null);
        setTouched(false);
      } catch (e) {
        if (reloadOnceForStaleBuild(e)) return;
        setMsg("Not deleted: no connection. Try again.");
      }
    });
  };

  const missing = state === "incomplete" && touched
    ? (!v.weight.trim() ? "lb?" : !v.reps.trim() ? "reps?" : "RIR?") : null;
  const field = "input set-input";
  const look = saving || pending ? "saving" : msg ? "error" : base && !dirty ? "saved" : "open";
  return (
    <div className="set-row" data-state={look}>
      <div className={`grid ${GRID} items-center`}>
        <span className="set-num mx-auto">{row.set_no}</span>
        <input aria-label={`${label} weight`} className={field} type="number" inputMode="decimal" step="any" min="0" value={v.weight} onChange={edit("weight")} onFocus={(e) => e.currentTarget.select()} />
        <input aria-label={`${label} reps`} className={field} type="number" inputMode="numeric" step="1" min="0" max="100" value={v.reps} onChange={edit("reps")} onFocus={(e) => e.currentTarget.select()} />
        <input aria-label={`${label} RIR`} className={`${field} ${missing === "RIR?" ? "!border-[var(--warn)]" : ""}`} type="number" inputMode="decimal" step="0.5" min="0" max="5" value={v.rir} onChange={edit("rir")} placeholder="RIR" />
        <span className="flex flex-col items-center justify-center gap-0.5 text-xs" aria-live="polite">
          {saving || pending ? <span className="spinner spinner-sm !border-[rgba(160,174,192,0.3)] !border-t-[var(--accent-2)]" aria-label="Saving" />
            : msg ? <button type="button" className="btn !px-1.5 !py-1 text-[11px]" onClick={() => { setMsg(null); void doSave(); }}>Retry</button>
            : base && !dirty ? <>
                <Check className="h-5 w-5 text-[var(--good)]" aria-label="Saved" />
                <button type="button" className="text-ink-3 hover:text-[var(--bad)]" onClick={remove} aria-label={`Delete ${label}`}><X className="h-3.5 w-3.5" aria-hidden /></button>
              </>
            : missing ? <span className="font-semibold text-[var(--warn)]">{missing}</span> : null}
        </span>
      </div>
      {msg ? <p className="mt-1 px-1 text-xs text-[var(--bad)]" role="alert">{msg}</p> : null}
      {/* A capped lift (Squat, SLDL) saved under 1 RIR: said at the set (ADR-086). */}
      {!msg && base && !dirty && underCap(exercise, v.rir) ? (
        <p className="mt-1 px-1 text-xs font-semibold text-[var(--warn)]">Under the 1 RIR cap: end the next set with a rep left.</p>
      ) : null}
    </div>
  );
}

/**
 * A swapped exercise (ADR-063): the substitute's sets, saved to their own table so they never count
 * for the original lift. One row per set: weight, reps, RIR, then Add set; each saved set has Delete.
 */
function SwapCard({ sessionId, original, substitute, sets, finished, undo, busy, msg }: {
  sessionId: string; original: string; substitute: string; sets: SwapSet[]; finished: boolean;
  undo: (() => void) | null; busy: boolean; msg: string | null;
}) {
  const last = sets.at(-1);
  const [w, setW] = useState(last ? String(last.weight) : "");
  const [r, setR] = useState("");
  const [rir, setRir] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [saving, start] = useTransition();
  const nextNo = Math.max(0, ...sets.map((x) => x.set_no)) + 1;
  const add = () => start(async () => {
    try {
      const res = await saveSwapSet({ sessionId, original, substitute, setNo: nextNo, weight: numOrNull(w), reps: numOrNull(r), rir: numOrNull(rir) });
      if (res.error) { setErr(res.error); return; }
      setErr(null); setR(""); setRir("");
    } catch (e) { if (!reloadOnceForStaleBuild(e)) setErr("No connection. Try again."); }
  });
  const del = (setNo: number) => start(async () => {
    try {
      const res = await deleteSwapSet({ sessionId, original, setNo });
      if (res.error) setErr(res.error);
    } catch (e) { if (!reloadOnceForStaleBuild(e)) setErr("No connection. Try again."); }
  });
  return (
    <section id={exId(original)} className="card scroll-mt-32 !p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="text-[17px] font-bold">{substitute} <span className="chip chip-progress ml-1 align-middle">Swap</span></h2>
          <p className="mt-0.5 text-xs text-ink-2">Instead of {original}. Doesn&apos;t count for {original}.</p>
        </div>
        {undo && !finished ? <button type="button" className="btn btn-ghost !px-2 text-xs" onClick={undo} disabled={busy}>Undo swap</button> : null}
      </div>
      {sets.length ? (
        <ul className="mt-2 flex flex-col gap-1 text-sm">
          {sets.map((x) => (
            <li key={x.set_no} className="flex items-center justify-between gap-2 rounded-xl bg-[var(--muted-bg)] px-3 py-1.5">
              <span className="tabular-nums">Set {x.set_no}: {x.weight} × {x.reps}{x.rir !== null ? ` @${x.rir}` : ""}</span>
              {!finished ? <button type="button" className="btn btn-ghost !p-2" aria-label={`Delete ${substitute} set ${x.set_no}`} disabled={saving} onClick={() => del(x.set_no)}><X className="h-4 w-4" aria-hidden /></button> : null}
            </li>
          ))}
        </ul>
      ) : <p className="mt-2 text-xs text-ink-2">No sets yet.</p>}
      {!finished && nextNo <= 20 ? (
        <div className="mt-2 grid grid-cols-[1fr_1fr_1fr_auto] items-end gap-2">
          <label className="text-[11px] text-ink-3">lb<input className="input w-full text-base" inputMode="decimal" value={w} onChange={(e) => setW(e.target.value)} aria-label={`${substitute} weight`} /></label>
          <label className="text-[11px] text-ink-3">Reps<input className="input w-full text-base" inputMode="numeric" value={r} onChange={(e) => setR(e.target.value)} aria-label={`${substitute} reps`} /></label>
          <label className="text-[11px] text-ink-3">RIR<input className="input w-full text-base" inputMode="decimal" value={rir} onChange={(e) => setRir(e.target.value)} aria-label={`${substitute} RIR`} /></label>
          <button type="button" className="btn btn-primary" onClick={add} disabled={saving}>Add set</button>
        </div>
      ) : null}
      {err || msg ? <p className="mt-1 text-xs text-[var(--bad)]" role="alert">{err ?? msg}</p> : null}
    </section>
  );
}
