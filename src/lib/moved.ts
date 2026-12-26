/** Old addresses -> their one home. Used by next.config redirects (permanent: false, so they can change). */
export const MOVED: [string, string][] = [
  // Retired 2026-12-19 (ADR-098): Coach, Log, Search and Data's many tabs fold into Home and Analytics (Lifts, Health).
  ["/insights", "/"], ["/coach", "/"], ["/coach/notes", "/"], ["/coach/history", "/"], ["/coach/vault", "/"],
  ["/search", "/"], ["/desk", "/"], ["/notes", "/"], ["/life", "/"], ["/log/habits", "/"],
  ["/trends", "/analysis"], ["/training", "/analysis"], ["/analysis/progress", "/analysis"], ["/analysis/training", "/analysis"],
  ["/analysis/compare", "/analysis"], ["/analysis/days", "/analysis"], ["/log/days", "/analysis"],
  ["/analysis/finance", "/analysis"], ["/analysis/business", "/analysis"], ["/analysis/goals", "/analysis"],
  ["/analysis/progress-money", "/analysis"], ["/analysis/search-money", "/analysis"],
  ["/sleep", "/analysis/health"], ["/nutrition", "/analysis/health"], ["/analysis/sleep", "/analysis/health"],
  ["/analysis/nutrition", "/analysis/health"], ["/analysis/markers", "/analysis/health"], ["/analysis/habits", "/analysis/health"],
  ["/analysis/tracking", "/analysis/health"], ["/analysis/archive", "/analysis/health"],
  ["/training/setup", "/settings/training"],
  ["/goals", "/settings"], ["/profile", "/settings/profile"], ["/obsidian", "/settings/obsidian"], ["/pipeline", "/settings/system"],
];
