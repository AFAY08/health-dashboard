import { z } from "zod";

/** A file that can never be ingested as-is. It is quarantined, not retried. */
export class QuarantineError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "QuarantineError";
  }
}

export type FileKind = "health" | "session" | "program";

export interface MetricRow {
  metric: string;
  value: number;
  unit: string | null;
  source: string | null;
}

export interface SleepRow {
  in_bed_start: string | null;
  in_bed_end: string | null;
  sleep_start: string | null;
  sleep_end: string | null;
  core_hr: number | null;
  deep_hr: number | null;
  rem_hr: number | null;
  awake_hr: number | null;
  in_bed_hr: number | null;
  total_sleep_hr: number;
  source: string | null;
  stages_mismatch: boolean;
}

export interface HealthDay {
  day: string;
  metrics: MetricRow[];
  sleep: SleepRow | null;
  warnings: string[];
}

const HEALTH_NAME = /^HealthAutoExport-(\d{4}-\d{2}-\d{2})\.json$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** "2026-11-24 23:23:00 -0500" -> "2026-11-24T23:23:00-05:00" */
export function toIso(haeDate: string): string {
  const m = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) ([+-])(\d{2})(\d{2})$/.exec(haeDate.trim());
  if (!m) throw new QuarantineError(`unrecognized date format: "${haeDate}"`);
  return `${m[1]}T${m[2]}${m[3]}${m[4]}:${m[5]}`;
}

/** Local calendar date of a Health Auto Export timestamp (never converted to UTC). */
export function localDay(haeDate: string): string {
  return toIso(haeDate).slice(0, 10);
}

const finite = z.number().refine(Number.isFinite, "not a finite number");

const healthSchema = z.object({
  data: z.object({
    metrics: z.array(
      z.object({
        name: z.string().min(1),
        units: z.string().optional(),
        data: z.array(z.record(z.string(), z.unknown())),
      }),
    ),
  }).passthrough(),
});

const standardRecord = z.object({ date: z.string(), qty: finite, source: z.string().optional() });
const heartRecord = z.object({ date: z.string(), Avg: finite, Min: finite, Max: finite });
const sleepRecord = z.object({
  date: z.string(),
  totalSleep: finite,
  core: finite.optional(),
  deep: finite.optional(),
  rem: finite.optional(),
  awake: finite.optional(),
  inBed: finite.optional(),
  inBedStart: z.string().optional(),
  inBedEnd: z.string().optional(),
  sleepStart: z.string().optional(),
  sleepEnd: z.string().optional(),
  source: z.string().optional(),
});

function zodMessage(err: z.ZodError): string {
  return err.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ");
}

/**
 * Parse one Health Auto Export daily file.
 * expectedUnits: metric -> unit from metric_catalog. A changed unit quarantines the file.
 */
export function parseHealthFile(
  fileName: string,
  json: unknown,
  expectedUnits: Record<string, string | null>,
): HealthDay {
  const nameMatch = HEALTH_NAME.exec(fileName);
  if (!nameMatch) throw new QuarantineError(`unexpected health file name: ${fileName}`);
  const day = nameMatch[1];

  const parsed = healthSchema.safeParse(json);
  if (!parsed.success) throw new QuarantineError(`invalid structure: ${zodMessage(parsed.error)}`);

  const warnings: string[] = [];
  const extraKeys = Object.keys(parsed.data.data).filter((k) => k !== "metrics");
  if (extraKeys.length) warnings.push(`ignored sections: ${extraKeys.join(", ")}`);

  const byMetric = new Map<string, MetricRow>();
  let sleep: SleepRow | null = null;

  const put = (row: MetricRow) => {
    if (byMetric.has(row.metric)) warnings.push(`duplicate metric ${row.metric}, last value kept`);
    const expected = expectedUnits[row.metric];
    if (expected && row.unit && expected !== row.unit) {
      throw new QuarantineError(`unit changed for ${row.metric}: expected ${expected}, got ${row.unit}`);
    }
    byMetric.set(row.metric, row);
  };

  for (const m of parsed.data.data.metrics) {
    if (m.data.length === 0) continue;
    if (m.data.length > 1) {
      throw new QuarantineError(
        `${m.name} has ${m.data.length} records; expected one daily aggregate`,
      );
    }
    const rec = m.data[0];
    const recDate = typeof rec.date === "string" ? rec.date : "";
    if (localDay(recDate) !== day) {
      throw new QuarantineError(`${m.name} dated ${recDate}, file is ${day}`);
    }

    if (m.name === "heart_rate") {
      const r = heartRecord.safeParse(rec);
      if (!r.success) throw new QuarantineError(`heart_rate: ${zodMessage(r.error)}`);
      const unit = m.units ?? "count/min";
      put({ metric: "heart_rate_avg", value: r.data.Avg, unit, source: null });
      put({ metric: "heart_rate_min", value: r.data.Min, unit, source: null });
      put({ metric: "heart_rate_max", value: r.data.Max, unit, source: null });
      continue;
    }

    if (m.name === "sleep_analysis") {
      const r = sleepRecord.safeParse(rec);
      if (!r.success) throw new QuarantineError(`sleep_analysis: ${zodMessage(r.error)}`);
      const s = r.data;
      // Watch not worn: the phone can still log in-bed time with zero sleep.
      // That is a missing night, not a 0 h night; storing 0 would skew averages.
      if (s.totalSleep <= 0) {
        warnings.push("sleep_analysis has no asleep time (tracker not worn?); night left blank");
        continue;
      }
      const stages = (s.core ?? 0) + (s.deep ?? 0) + (s.rem ?? 0);
      const hasStages = s.core !== undefined || s.deep !== undefined || s.rem !== undefined;
      const mismatch = hasStages && Math.abs(stages - s.totalSleep) > 0.1;
      if (mismatch) {
        warnings.push(
          `sleep stages sum ${stages.toFixed(2)}h differs from totalSleep ${s.totalSleep.toFixed(2)}h`,
        );
      }
      const iso = (v?: string) => (v ? toIso(v) : null);
      sleep = {
        in_bed_start: iso(s.inBedStart),
        in_bed_end: iso(s.inBedEnd),
        sleep_start: iso(s.sleepStart),
        sleep_end: iso(s.sleepEnd),
        core_hr: s.core ?? null,
        deep_hr: s.deep ?? null,
        rem_hr: s.rem ?? null,
        awake_hr: s.awake ?? null,
        in_bed_hr: s.inBed ?? null,
        total_sleep_hr: s.totalSleep,
        source: s.source || null,
        stages_mismatch: mismatch,
      };
      put({ metric: "sleep_total_hr", value: s.totalSleep, unit: "hr", source: s.source || null });
      continue;
    }

    const r = standardRecord.safeParse(rec);
    if (!r.success) throw new QuarantineError(`${m.name}: ${zodMessage(r.error)}`);
    put({ metric: m.name, value: r.data.qty, unit: m.units ?? null, source: r.data.source || null });
  }

  return { day, metrics: [...byMetric.values()], sleep, warnings };
}

// ---------------------------------------------------------------- training

const setSchema = z.object({
  set: z.number().int().min(1),
  weight: finite.min(0),
  reps: z.number().int().min(0).max(100),
  rir: z.number().int().min(0).max(5).nullable().optional(),
  unit: z.literal("lb").default("lb"),
  note: z.string().optional().default(""),
  // v2: warmups are logged but never counted; rest (minutes) is optional
  warmup: z.boolean().optional().default(false),
  rest_min: finite.min(0).max(30).nullable().optional(),
});

const sessionSchema = z.object({
  schema_version: z.union([z.literal(1), z.literal(2)]),
  type: z.literal("session"),
  session_id: z.string().uuid(),
  program_version: z.string().nullable().optional(),
  date: z.string().regex(DAY),
  sent_at: z.string().datetime({ offset: true }),
  day: z.string().min(1),
  session_note: z.string().optional().default(""),
  start_time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable().optional(),
  exercises: z
    .array(
      z.object({
        name: z.string().min(1),
        order: z.number().int().min(1),
        unilateral: z.boolean(),
        limiter: z.string().nullable().optional(),
        sets: z.array(setSchema).min(1),
      }),
    )
    .min(1),
});

export type WorkoutSession = z.infer<typeof sessionSchema>;

export function parseSessionFile(json: unknown, today: string): { session: WorkoutSession; warnings: string[] } {
  const r = sessionSchema.safeParse(json);
  if (!r.success) throw new QuarantineError(`invalid session: ${zodMessage(r.error)}`);
  const s = r.data;
  if (s.date > today) throw new QuarantineError(`session date ${s.date} is in the future`);
  const warnings: string[] = [];
  const names = new Set<string>();
  for (const e of s.exercises) {
    if (names.has(e.name)) throw new QuarantineError(`exercise listed twice: ${e.name}`);
    names.add(e.name);
    const setNos = new Set<string>();
    for (const st of e.sets) {
      const key = `${st.warmup ? "warmup " : ""}${st.set}`;
      if (setNos.has(key)) throw new QuarantineError(`${e.name} has ${st.warmup ? "warmup " : ""}set ${st.set} twice`);
      setNos.add(key);
      if (!st.warmup && (st.rir === undefined || st.rir === null)) warnings.push(`${e.name} set ${st.set} has no RIR`);
    }
    if (!e.sets.some((st) => !st.warmup)) warnings.push(`${e.name} has only warmup sets`);
  }
  return { session: s, warnings };
}

const programSchema = z.object({
  schema_version: z.union([z.literal(1), z.literal(2)]),
  type: z.literal("program"),
  program_version: z.string().min(1),
  applied_at: z.string().datetime({ offset: true }),
  days: z
    .array(
      z.object({
        day: z.string().min(1),
        exercises: z.array(
          z.object({
            name: z.string().min(1),
            order: z.number().int().min(1),
            sets: z.number().int().min(1).max(20),
            unilateral: z.boolean(),
            // v2 (Part 6): rep range per exercise, and warmup rows to build
            rep_min: z.number().int().min(1).max(50).optional(),
            rep_max: z.number().int().min(1).max(50).optional(),
            warmups: z.number().int().min(0).max(10).optional(),
            setup: z.string().max(500).optional(),
          }).refine((e) => (e.rep_min === undefined) === (e.rep_max === undefined) && (e.rep_min ?? 0) <= (e.rep_max ?? 0),
            "rep_min and rep_max go together, and rep_min <= rep_max"),
        ),
      }),
    )
    .min(1),
});

export type ProgramVersion = z.infer<typeof programSchema>;

export function parseProgramFile(json: unknown): ProgramVersion {
  const r = programSchema.safeParse(json);
  if (!r.success) throw new QuarantineError(`invalid program: ${zodMessage(r.error)}`);
  return r.data;
}
