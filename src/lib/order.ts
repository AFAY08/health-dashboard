/**
 * Exercise order (ADR-026, ADR-095): which lifts a one-time order makes not comparable. Pure, so the gym says what
 * the database flags. Must match public.workout_sync_order_flags (migration 20261213000002): a lift moved when a lift
 * that trains one of its muscles (the Part 4 ledger, credit > 0) now comes before it, or no longer does.
 */

/** The lifts an order moves (in the order done). `muscles`: each exercise's credited muscles; a lift with none never moves. */
export function movedByOrder(done: string[], program: string[], muscles: Record<string, string[]>): string[] {
  const before = (list: string[], x: string) => new Set(list.slice(0, Math.max(0, list.indexOf(x))));
  return done.filter((x) => {
    if (!program.includes(x)) return false;
    const now = before(done, x), was = before(program, x);
    const changed = [...now].filter((y) => !was.has(y)).concat([...was].filter((y) => !now.has(y)));
    const mine = new Set(muscles[x] ?? []);
    return changed.some((y) => (muscles[y] ?? []).some((m) => mine.has(m)));
  });
}
