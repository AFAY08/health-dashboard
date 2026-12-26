/**
 * An in-memory stand-in for the Supabase client with the PostgREST filters the loaders use
 * (eq, neq, gt, gte, lt, lte, in, is, not, or, order, range, limit, maybeSingle, single, count/head).
 * Tables missing from `tables` read as empty; RPCs answer `rpcs[name]` or an empty list. No RLS: it proves
 * that two code paths read the same rows the same way, never permissions.
 */
type Row = Record<string, unknown>;
type Pred = (r: Row) => boolean;

const cmp = (op: string, v: unknown, val: unknown): boolean => {
  const a = v === undefined ? null : v;
  switch (op) {
    case "eq": return a !== null && String(a) === String(val);
    case "neq": return a !== null && String(a) !== String(val);
    case "gt": return a !== null && (typeof a === "number" ? a > Number(val) : String(a) > String(val));
    case "gte": return a !== null && (typeof a === "number" ? a >= Number(val) : String(a) >= String(val));
    case "lt": return a !== null && (typeof a === "number" ? a < Number(val) : String(a) < String(val));
    case "lte": return a !== null && (typeof a === "number" ? a <= Number(val) : String(a) <= String(val));
    case "in": return a !== null && (val as unknown[]).map(String).includes(String(a));
    case "is": return val === null || val === "null" ? a === null : a === val;
    default: throw new Error(`fake db: unsupported op ${op}`);
  }
};

function orPred(expr: string): Pred {
  const parts = expr.split(",").map((p) => {
    const m = /^([a-z_]+)\.(eq|neq|gt|gte|lt|lte|is)\.(.*)$/.exec(p);
    if (!m) throw new Error(`fake db: unsupported or() part ${p}`);
    return (r: Row) => cmp(m[2], r[m[1]], m[3] === "null" ? null : m[3]);
  });
  return (r) => parts.some((f) => f(r));
}

export function fakeDb(tables: Record<string, Row[]>, rpcs: Record<string, unknown> = {}) {
  const from = (table: string) => {
    const preds: Pred[] = [];
    const orders: [string, boolean][] = [];
    let range: [number, number] | null = null, limit: number | null = null, head = false, count = false;
    const run = () => {
      let rows = (tables[table] ?? []).filter((r) => preds.every((p) => p(r)));
      for (const [k, asc] of [...orders].reverse()) rows = [...rows].sort((a, b) => (a[k] === b[k] ? 0 : (String(a[k]) > String(b[k]) ? 1 : -1) * (asc ? 1 : -1)));
      const n = rows.length;
      if (range) rows = rows.slice(range[0], range[1] + 1);
      if (limit !== null) rows = rows.slice(0, limit);
      return { data: head ? null : rows, error: null, count: count ? n : null };
    };
    const q: Record<string, unknown> = {
      select: (_cols?: string, o?: { count?: string; head?: boolean }) => { head = !!o?.head; count = !!o?.count; return q; },
      not: (col: string, op: string, val: unknown) => { preds.push((r) => !cmp(op, r[col], val)); return q; },
      or: (expr: string) => { preds.push(orPred(expr)); return q; },
      order: (col: string, o?: { ascending?: boolean }) => { orders.push([col, o?.ascending !== false]); return q; },
      range: (a: number, b: number) => { range = [a, b]; return q; },
      limit: (n: number) => { limit = n; return q; },
      maybeSingle: async () => { const r = run(); return { ...r, data: (r.data ?? [])[0] ?? null }; },
      single: async () => { const r = run(); return { ...r, data: (r.data ?? [])[0] ?? null }; },
      then: (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve().then(run).then(ok, bad),
    };
    for (const op of ["eq", "neq", "gt", "gte", "lt", "lte", "in", "is"]) q[op] = (col: string, val: unknown) => { preds.push((r) => cmp(op, r[col], val)); return q; };
    return q;
  };
  return { from, rpc: async (name: string) => ({ data: rpcs[name] ?? [], error: null }) } as never;
}
