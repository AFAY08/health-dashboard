/**
 * Metric registry: how each Health Auto Export metric is shown.
 * Database names come from public.metric_catalog; this file only decides presentation.
 * To show a new metric on the Overview, add it to a group in OVERVIEW_GROUPS.
 */

export type Better = "up" | "down" | "none";

export interface MetricDef {
  metric: string;
  label: string;
  unit: string;
  digits: number;
  /** Which direction counts as an improvement (colors the delta). */
  better: Better;
  /** Value is hours: shown as "7h 36m". */
  hours?: boolean;
  /** When the day has no value, show the latest earlier value (e.g. weight is not measured daily). */
  carryForward?: boolean;
}

export const OVERVIEW_GROUPS: { title: string; metrics: MetricDef[] }[] = [
  { title: "Recovery", metrics: [
    { metric: "sleep_total_hr", label: "Sleep", unit: "", digits: 1, better: "up", hours: true },
    { metric: "resting_heart_rate", label: "Resting HR", unit: "bpm", digits: 0, better: "down" },
  ] },
  { title: "Activity", metrics: [
    { metric: "step_count", label: "Steps", unit: "", digits: 0, better: "up" },
    { metric: "active_energy", label: "Active energy", unit: "kcal", digits: 0, better: "up" },
  ] },
  { title: "Nutrition", metrics: [
    { metric: "dietary_energy", label: "Calories", unit: "kcal", digits: 0, better: "none" },
    { metric: "protein", label: "Protein", unit: "g", digits: 0, better: "up" },
  ] },
  { title: "Body & vitals", metrics: [
    { metric: "weight_body_mass", label: "Weight", unit: "lb", digits: 1, better: "none", carryForward: true },
    { metric: "respiratory_rate", label: "Resp. rate", unit: "/min", digits: 1, better: "none" },
  ] },
];

export const OVERVIEW_METRICS = OVERVIEW_GROUPS.flatMap((g) => g.metrics.map((m) => m.metric));

/** Nutrition metrics only count on complete days (food logged). Matches metric_catalog.category = 'nutrition'. */
export const NUTRITION_MACROS = [
  { metric: "dietary_energy", label: "Calories", unit: "kcal" },
  { metric: "protein", label: "Protein", unit: "g" },
  { metric: "carbohydrates", label: "Carbs", unit: "g" },
  { metric: "total_fat", label: "Fat", unit: "g" },
] as const;

const NUTRITION_SET = new Set<string>(NUTRITION_MACROS.map((m) => m.metric));
export const isNutritionMetric = (metric: string) => NUTRITION_SET.has(metric);
