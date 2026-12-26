

export const CHECKIN_KINDS = ["disagreements", "questions", "limiter", "proposals", "corrections", "waist", "due", "habitTests", "targets", "offers"] as const;
export type CheckinKind = (typeof CHECKIN_KINDS)[number];
export type CheckinCounts = Record<CheckinKind, number>;

/** The lists the check-in renders (only their lengths matter here). */
export interface CheckinLists {
  disagreements: readonly unknown[]; questions: readonly unknown[]; limiter: readonly unknown[]; proposals: readonly unknown[];
  corrections: readonly unknown[]; waistDue: string | null; due: readonly unknown[]; habitTests: readonly unknown[];
  targets: readonly unknown[]; offers: readonly unknown[];
}

export const checkinTotal = (c: CheckinCounts): number => CHECKIN_KINDS.reduce((s, k) => s + c[k], 0);
