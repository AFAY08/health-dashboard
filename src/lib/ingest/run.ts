import "server-only";
import { downloadText, listFolder, type DriveFile } from "@/lib/drive";
import { type Db, must } from "@/lib/db";
import { dataChanged } from "@/lib/cache";
import { adminClient } from "@/lib/supabase/admin";
import { localToday } from "@/lib/time";
import { QuarantineError } from "./parse";
import { type RawFile, type Source, SOURCES, sourceFor } from "./sources";

/** Re-list a window before the cursor; the (file id, md5) key makes the overlap harmless. */
const CURSOR_OVERLAP_MS = 60 * 60 * 1000;
const DOWNLOAD_CONCURRENCY = 8;
const CLAIM_BATCH = 25;
const MAX_TEXT_KEPT = 100_000;

export interface IngestResult {
  runId: string;
  seen: number;
  new: number;
  ingested: number;
  skipped: number;
  failed: number;
  quarantined: number;
  errors: string[];
}

/** Sources whose folder env var is set, in registry order. */
function configuredSources(): { source: Source; folderId: string }[] {
  const out = SOURCES.flatMap((source) => {
    const folderId = process.env[source.folderEnv];
    return folderId ? [{ source, folderId }] : [];
  });
  if (!out.length) throw new Error("no DRIVE_*_FOLDER_ID environment variables are set");
  return out;
}

const errorMessage = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** Download one file and register its version (pending). Unparseable JSON is kept and quarantined. */
async function register(db: Db, source: Source, f: DriveFile, result: IngestResult) {
  const text = await downloadText(f.id);
  let payload: unknown;
  let unparseable = false;
  try {
    payload = JSON.parse(text);
  } catch {
    payload = { unparseable_text: text.slice(0, MAX_TEXT_KEPT) };
    unparseable = true;
  }
  const rows = await must(db.rpc("register_raw_file", {
    p_drive_file_id: f.id,
    p_md5: f.md5Checksum,
    p_name: f.name,
    p_kind: source.kind,
    p_modified_time: f.modifiedTime,
    p_payload: payload,
  }));
  const row = (rows as { id: string; is_new: boolean }[])[0];
  if (!row?.is_new) return;
  result.new++;
  if (unparseable) {
    await must(db.rpc("mark_raw_file", { p_id: row.id, p_status: "quarantined", p_error: "file is not valid JSON" }));
  }
}

/** Step 1: find new file versions in Drive and register them (pending). */
async function discover(db: Db, result: IngestResult) {
  for (const { source, folderId } of configuredSources()) {
    const cursor = await must(
      db.from("ingest_cursors").select("last_modified_time").eq("folder_id", folderId).maybeSingle(),
    );
    const after = cursor
      ? new Date(new Date(cursor.last_modified_time).getTime() - CURSOR_OVERLAP_MS).toISOString()
      : undefined;

    const files = (await listFolder(folderId, after)).filter(
      (f) => f.name.toLowerCase().endsWith(".json") && f.md5Checksum,
    );
    result.seen += files.length;
    if (!files.length) continue;

    const known = await must(
      db.from("raw_files").select("drive_file_id, md5").in("drive_file_id", files.map((f) => f.id)),
    );
    const knownKeys = new Set((known ?? []).map((k) => `${k.drive_file_id}:${k.md5}`));
    const todo = files.filter((f) => !knownKeys.has(`${f.id}:${f.md5Checksum}`));
    result.skipped += files.length - todo.length;

    for (let i = 0; i < todo.length; i += DOWNLOAD_CONCURRENCY) {
      await Promise.all(todo.slice(i, i + DOWNLOAD_CONCURRENCY).map((f) => register(db, source, f, result)));
    }

    const newest = files.reduce((m, f) => (f.modifiedTime > m ? f.modifiedTime : m), files[0].modifiedTime);
    await must(db.from("ingest_cursors").upsert({ folder_id: folderId, last_modified_time: newest }));
  }
}

/**
 * Step 2: claim pending files and apply each in its own transaction.
 * Sequential on purpose: two versions of the same day must not be applied concurrently.
 */
async function processPending(db: Db, result: IngestResult) {
  const catalog = await must(db.from("metric_catalog").select("metric, expected_unit"));
  const ctx = {
    units: Object.fromEntries((catalog ?? []).map((c) => [c.metric, c.expected_unit])),
    today: localToday(),
  };

  for (;;) {
    const batch = (await must(db.rpc("claim_raw_files", { p_limit: CLAIM_BATCH }))) as RawFile[];
    if (!batch.length) break;
    for (const file of batch) {
      try {
        const status = await sourceFor(file.kind).apply(db, file, ctx);
        if (status === "superseded") result.skipped++;
        else result.ingested++;
      } catch (err) {
        const message = errorMessage(err);
        const quarantine = err instanceof QuarantineError;
        await must(db.rpc("mark_raw_file", { p_id: file.id, p_status: quarantine ? "quarantined" : "failed", p_error: message }));
        if (quarantine) result.quarantined++;
        else result.failed++;
        result.errors.push(`${file.name}: ${message}`);
      }
    }
  }
}

/** One ingest run. Safe to call any number of times, including concurrently. */
export async function runIngest(trigger: string): Promise<IngestResult> {
  const db = adminClient();
  const run = await must(db.from("ingest_runs").insert({ trigger }).select("id").single());
  if (!run) throw new Error("could not create ingest run");
  const result: IngestResult = {
    runId: run.id, seen: 0, new: 0, ingested: 0, skipped: 0, failed: 0, quarantined: 0, errors: [],
  };
  let fatal: string | null = null;
  try {
    await discover(db, result);
    await processPending(db, result);
  } catch (err) {
    fatal = errorMessage(err);
    result.errors.push(fatal);
  }
  await db
    .from("ingest_runs")
    .update({
      finished_at: new Date().toISOString(),
      files_seen: result.seen,
      files_new: result.new,
      files_ingested: result.ingested,
      files_skipped: result.skipped,
      files_failed: result.failed,
      files_quarantined: result.quarantined,
      error: fatal ?? (result.errors.length ? result.errors.slice(0, 20).join("\n") : null),
    })
    .eq("id", run.id);
  if (result.ingested) dataChanged(); // the dashboard's cached coach data loads fresh on the next visit (ADR-035)
  if (fatal) throw new Error(`ingest run ${run.id} failed: ${fatal}`);
  return result;
}

/** One-line summary for the Pipeline page banner. */
export const describeResult = (r: IngestResult) =>
  `${r.new} new, ${r.ingested} ingested, ${r.skipped} unchanged, ${r.quarantined} quarantined, ${r.failed} failed`;
