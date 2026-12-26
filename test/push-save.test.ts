/**
 * The bedtime notification never stored a subscription (2026-12-11): the action used PostgREST's upsert, which
 * writes every column on conflict, endpoint included, and the owner may only update (p256dh, auth), so Postgres
 * answered "permission denied" every time. Mistakes to Avoid row 26; the SQL side is scripts/db/push.test.sql.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";

type Row = { id: string; endpoint: string; p256dh: string; auth: string };
let rows: Row[] = [];
let upserts = 0;
const denied = { message: "permission denied for table push_subscriptions", code: "42501" };
const table = () => {
  const filt: [string, unknown][] = [];
  let op: "select" | "update" | "delete" = "select", patch: Partial<Row> = {};
  const match = () => rows.filter((r) => filt.every(([k, v]) => (r as Record<string, unknown>)[k] === v));
  const q: Record<string, unknown> = {
    upsert: async () => { upserts++; return { data: null, error: denied }; }, // what Postgres answers the owner
    insert: async (r: Omit<Row, "id">) => {
      if (rows.some((x) => x.endpoint === r.endpoint)) return { data: null, error: { message: "duplicate key value violates unique constraint", code: "23505" } };
      rows.push({ id: String(rows.length + 1), ...r }); return { data: null, error: null };
    },
    update: (p: Partial<Row>) => { op = "update"; patch = p; return q; },
    delete: () => { op = "delete"; return q; },
    select: () => q,
    eq: (k: string, v: unknown) => { filt.push([k, v]); return q; },
    maybeSingle: async () => ({ data: match()[0] ?? null, error: null }),
    then: (ok: (v: unknown) => unknown) => {
      const m = match();
      if (op === "update") { if ("endpoint" in patch) return Promise.resolve({ data: null, error: denied }).then(ok); m.forEach((r) => Object.assign(r, patch)); }
      if (op === "delete") rows = rows.filter((r) => !m.includes(r));
      return Promise.resolve({ data: m.map((r) => ({ id: r.id })), error: null }).then(ok);
    },
  };
  return q;
};
vi.mock("@/lib/supabase/server", () => ({ ownerDb: async () => ({ from: () => table() }) }));
vi.mock("@/lib/cache", () => ({ revalidate: () => {} }));
vi.mock("@/lib/push", () => ({ sendTestPush: async () => ({ ok: true, status: 201 }) }));

const sub = (p256dh = "k1") => ({ endpoint: "https://web.push.apple.com/abc", keys: { p256dh, auth: "a1" } });

describe("savePushSubscription stores the row as the owner can", () => {
  beforeEach(() => { rows = []; upserts = 0; });
  it("a new phone is inserted and confirmed", async () => {
    const { savePushSubscription } = await import("@/app/(app)/settings/profile/actions");
    expect(await savePushSubscription(sub())).toEqual({ ok: true });
    expect(rows).toHaveLength(1);
    expect(upserts).toBe(0);
  });
  it("the same phone again refreshes its keys (no upsert, no endpoint write)", async () => {
    const { savePushSubscription } = await import("@/app/(app)/settings/profile/actions");
    await savePushSubscription(sub("k1"));
    expect(await savePushSubscription(sub("k2"))).toEqual({ ok: true });
    expect(rows).toEqual([expect.objectContaining({ p256dh: "k2" })]);
  });
  it("a refused write returns the real error instead of throwing", async () => {
    const { savePushSubscription } = await import("@/app/(app)/settings/profile/actions");
    const r = await savePushSubscription({ endpoint: "http://not-https", keys: { p256dh: "k", auth: "a" } });
    expect(r.ok).toBe(false);
  });
  it("the test push reports what the push service answered", async () => {
    const { savePushSubscription, testPushSubscription } = await import("@/app/(app)/settings/profile/actions");
    await savePushSubscription(sub());
    expect(await testPushSubscription(sub().endpoint)).toEqual({ ok: true, status: 201 });
    expect((await testPushSubscription("https://other")).error).toMatch(/isn't saved on the server/);
  });
});

describe("the toggle says On only for a saved row", () => {
  it("On comes from the server's endpoints, not just the browser's subscription", () => {
    const src = readFileSync("src/components/push-toggle.tsx", "utf8");
    expect(src).toMatch(/const stored = !!sub && savedKey\.split\("\\n"\)\.includes\(sub\.endpoint\)/);
    expect(src).toMatch(/setState\(stored \? "on" : "off"\)/);
    expect(readFileSync("src/app/(app)/settings/profile/actions.ts", "utf8")).not.toMatch(/push_subscriptions"\)\s*\.upsert/);
  });
  it("push answers name the status", async () => {
    vi.doUnmock("@/lib/push");
    const { pushAnswer } = await vi.importActual<typeof import("@/lib/push")>("@/lib/push");
    expect(pushAnswer(410, "")).toMatch(/answered 410: this subscription is gone/);
    expect(pushAnswer(403, "bad jwt")).toMatch(/answered 403: the server's keys don't match.*bad jwt/);
  });
});
