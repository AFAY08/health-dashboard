/**
 * Pins the ingest run's behavior: which files are fetched, what is registered,
 * how parse failures are classified, and what the run row records.
 * Drive and the database are fakes that record every call.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

type Op = [string, ...unknown[]];
const log: { table?: string; rpc?: string; ops?: Op[]; args?: unknown }[] = [];
let respond: (table: string, ops: Op[]) => { data?: unknown; error?: { message: string } | null; count?: number };
let rpcRespond: (fn: string, args: Record<string, unknown>) => { data?: unknown; error?: { message: string } | null };

function builder(table: string) {
  const ops: Op[] = [];
  const b: Record<string, unknown> = {};
  for (const m of ["select", "eq", "in", "insert", "update", "upsert", "order", "limit", "gte", "lte", "is"]) {
    b[m] = (...a: unknown[]) => { ops.push([m, ...a]); return b; };
  }
  const run = () => { log.push({ table, ops }); return Promise.resolve({ data: null, error: null, ...respond(table, ops) }); };
  b.single = () => { ops.push(["single"]); return run(); };
  b.maybeSingle = () => { ops.push(["maybeSingle"]); return run(); };
  b.then = (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => run().then(ok, bad);
  return b;
}
vi.mock("@/lib/supabase/admin", () => ({
  adminClient: () => ({
    from: (t: string) => builder(t),
    rpc: (fn: string, args: Record<string, unknown>) => {
      log.push({ rpc: fn, args });
      return Promise.resolve({ data: null, error: null, ...rpcRespond(fn, args) });
    },
  }),
}));

const files: Record<string, { id: string; name: string; md5Checksum?: string; modifiedTime: string; mimeType: string }[]> = {};
const bodies: Record<string, string> = {};
vi.mock("@/lib/drive", () => ({
  listFolder: vi.fn(async (folder: string) => files[folder] ?? []),
  downloadText: vi.fn(async (id: string) => bodies[id]),
}));

const healthJson = (day: string) => JSON.stringify({ data: { metrics: [{ name: "step_count", units: "count", data: [{ date: `${day} 00:00:00 -0500`, qty: 5000 }] }] } });

beforeEach(() => {
  log.length = 0;
  for (const k of Object.keys(files)) delete files[k];
  vi.stubEnv("DRIVE_HEALTH_FOLDER_ID", "H");
  vi.stubEnv("DRIVE_SESSIONS_FOLDER_ID", "S");
  vi.stubEnv("DRIVE_PROGRAM_FOLDER_ID", "");
});

describe("runIngest", () => {
  it("discovers, registers, applies and records a run", async () => {
    files.H = [
      { id: "h1", name: "HealthAutoExport-2026-11-25.json", md5Checksum: "a", modifiedTime: "2026-11-26T07:00:00Z", mimeType: "application/json" },
      { id: "h2", name: "HealthAutoExport-2026-11-24.json", md5Checksum: "b", modifiedTime: "2026-11-25T07:00:00Z", mimeType: "application/json" },
      { id: "h3", name: "notes.txt", md5Checksum: "c", modifiedTime: "2026-11-26T08:00:00Z", mimeType: "text/plain" },
      { id: "h4", name: "HealthAutoExport-2026-11-23.json", md5Checksum: "d", modifiedTime: "2026-11-24T07:00:00Z", mimeType: "application/json" },
    ];
    bodies.h1 = healthJson("2026-11-25");
    bodies.h4 = "{not json";

    respond = (table, ops) => {
      if (table === "ingest_runs" && ops[0][0] === "insert") return { data: { id: "run-1" } };
      if (table === "ingest_cursors") return { data: table === "ingest_cursors" && ops.some((o) => o[2] === "S") ? { last_modified_time: "2026-11-26T11:30:00Z" } : null };
      if (table === "raw_files") return { data: [{ drive_file_id: "h2", md5: "b" }] };
      if (table === "metric_catalog") return { data: [{ metric: "step_count", expected_unit: "count" }] };
      return {};
    };
    let claimed = false;
    rpcRespond = (fn, args) => {
      if (fn === "register_raw_file") return { data: [{ id: `raw-${args.p_drive_file_id}`, is_new: true }] };
      if (fn === "claim_raw_files") {
        if (claimed) return { data: [] };
        claimed = true;
        return { data: [
          { id: "raw-h1", name: "HealthAutoExport-2026-11-25.json", kind: "health", modified_time: "2026-11-26T07:00:00Z", payload: JSON.parse(bodies.h1) },
        ] };
      }
      if (fn === "apply_health_day") return { data: "ingested" };
      return {};
    };

    const { runIngest } = await import("@/lib/ingest/run");
    const { listFolder } = await import("@/lib/drive");
    const r = await runIngest("manual");

    expect(r).toMatchObject({ runId: "run-1", seen: 3, new: 2, ingested: 1, skipped: 1, failed: 0, quarantined: 0 });
    // Only the health feed is read: workouts and the program come from the dashboard (ADR-015).
    expect(vi.mocked(listFolder).mock.calls).toEqual([["H", undefined]]);

    const rpcs = log.filter((l) => l.rpc).map((l) => l.rpc);
    expect(rpcs.filter((f) => f === "register_raw_file")).toHaveLength(2);
    // Invalid JSON is registered with a placeholder payload, then quarantined.
    const reg4 = log.find((l) => l.rpc === "register_raw_file" && (l.args as { p_drive_file_id: string }).p_drive_file_id === "h4");
    expect((reg4!.args as { p_payload: unknown }).p_payload).toEqual({ unparseable_text: "{not json" });
    expect(log.filter((l) => l.rpc === "mark_raw_file").map((l) => l.args)).toEqual([
      { p_id: "raw-h4", p_status: "quarantined", p_error: "file is not valid JSON" },
    ]);
    const apply = log.find((l) => l.rpc === "apply_health_day")!.args as Record<string, unknown>;
    expect(apply).toMatchObject({ p_raw_file_id: "raw-h1", p_day: "2026-11-25", p_source_modified: "2026-11-26T07:00:00Z", p_sleep: null, p_warnings: [] });

    const cursorWrites = log.filter((l) => l.table === "ingest_cursors" && l.ops![0][0] === "upsert").map((l) => l.ops![0][1]);
    expect(cursorWrites).toEqual([
      { folder_id: "H", last_modified_time: "2026-11-26T07:00:00Z" },
    ]);
    const final = log.filter((l) => l.table === "ingest_runs").at(-1)!.ops![0][1] as Record<string, unknown>;
    expect(final).toMatchObject({ files_seen: 3, files_new: 2, files_ingested: 1, files_skipped: 1, files_failed: 0, files_quarantined: 0 });
  });

  it("records and rethrows a fatal error", async () => {
    vi.stubEnv("DRIVE_HEALTH_FOLDER_ID", "");
    vi.stubEnv("DRIVE_SESSIONS_FOLDER_ID", "");
    respond = (table) => (table === "ingest_runs" ? { data: { id: "run-2" } } : {});
    rpcRespond = () => ({});
    const { runIngest } = await import("@/lib/ingest/run");
    await expect(runIngest("manual")).rejects.toThrow("ingest run run-2 failed: no DRIVE_*_FOLDER_ID environment variables are set");
    const final = log.filter((l) => l.table === "ingest_runs").at(-1)!.ops![0][1] as Record<string, unknown>;
    expect(final.error).toBe("no DRIVE_*_FOLDER_ID environment variables are set");
  });
});
