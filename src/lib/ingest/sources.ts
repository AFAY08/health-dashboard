import "server-only";
import { type Db, must } from "../db";
import { type FileKind, parseHealthFile } from "./parse";

/** A claimed raw_files row. */
export interface RawFile {
  id: string;
  name: string;
  kind: FileKind;
  modified_time: string;
  payload: unknown;
}

export interface ApplyContext {
  /** metric -> expected unit, from metric_catalog. */
  units: Record<string, string>;
  /** Today in the owner's timezone (sessions dated later are quarantined). */
  today: string;
}

/**
 * One Drive folder feeding one kind of file. To add a feed:
 *  1. add the kind to FileKind and its validator to parse.ts (throw QuarantineError for bad files),
 *  2. add an apply_* SQL function that replaces its unit in one transaction and returns
 *     'ingested' or 'superseded',
 *  3. add an entry here and set the folder env var on Vercel.
 */
export interface Source {
  kind: FileKind;
  folderEnv: string;
  /** Parse and apply one file. Returns the database status ('ingested' | 'superseded'). */
  apply(db: Db, file: RawFile, ctx: ApplyContext): Promise<string>;
}

export const SOURCES: Source[] = [
  {
    kind: "health",
    folderEnv: "DRIVE_HEALTH_FOLDER_ID",
    async apply(db, file, ctx) {
      const h = parseHealthFile(file.name, file.payload, ctx.units);
      return must(db.rpc("apply_health_day", {
        p_raw_file_id: file.id,
        p_day: h.day,
        p_source_modified: file.modified_time,
        p_metrics: h.metrics,
        p_sleep: h.sleep,
        p_warnings: h.warnings,
      }));
    },
  },
  // Workouts and the program come only from the dashboard (ADR-015); the sheet feeds are retired.
];

export const sourceFor = (kind: FileKind) => {
  const s = SOURCES.find((x) => x.kind === kind);
  if (!s) throw new Error(`no ingest source for kind "${kind}"`);
  return s;
};
