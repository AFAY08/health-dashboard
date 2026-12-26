/**
 * Site structure (the owner, 2026-12-19, ADR-098): three sections. Home = the day's flags, scores and goal,
 * Analytics = every number (Lifts, Health), Settings = how it's set up. The workout logger is the top bar's
 * Workout switch. The sidebar (desktop) and the bottom bar (phone) list the sections; a page's tabs list
 * its section's pages. To add a page: create it under the section's folder and add a tab here.
 */
import { BarChart3, LayoutDashboard, Settings, type LucideIcon } from "lucide-react";

export interface Tab {
  href: string; label: string;
  /** What the page is for, one line. Required: it's how Obsidian's generated Features page lists it. */
  what: string;
}
export interface Section {
  href: string;
  label: string;
  icon: LucideIcon;
  /** One line under the label in the sidebar. */
  hint: string;
  /** What the section's landing page does, one line (Features page). */
  what: string;
  /** Path prefixes that belong to this section. */
  match: string[];
  tabs: Tab[];
}

export const SECTIONS: Section[] = [
  { href: "/", label: "Home", icon: LayoutDashboard, hint: "Flags, scores, today's goal", what: "Today's and this week's score, the day's flags (code's rules and the morning coach's), and today's goal: the planned session and targets.", match: [], tabs: [] },
  { href: "/analysis", label: "Analytics", icon: BarChart3, hint: "Lifts and health", what: "Every lift's numbers and history, and sleep, food, steps, weight and resting HR.", match: ["/analysis", "/day/"], tabs: [
    { href: "/analysis", label: "Lifts", what: "Each lift: best set, last session, trend and every session, easy to find." },
    { href: "/analysis/health", label: "Health", what: "Sleep, macros, steps, weight and resting HR over time." },
  ] },
  { href: "/settings", label: "Settings", icon: Settings, hint: "Goals, program, sync", what: "How the app is set up for you.", match: ["/settings"], tabs: [
    { href: "/settings", label: "Goals", what: "Goal, weekly gain rate, sleep and bedtime targets, steps, lift goals." },
    { href: "/settings/profile", label: "Profile", what: "Training split and schedule, profile details, sign out." },
    { href: "/settings/training/program", label: "Training program", what: "The program, exercise notes and the v7 ledger (tabs below)." },
    { href: "/settings/obsidian", label: "Obsidian", what: "Read-only sync key and the Windows task that writes the coach notes and project docs into this vault." },
    { href: "/settings/system", label: "System", what: "Data pipeline health: Drive files, ingest runs, warnings." },
  ] },
];

/**
 * Settings > Training program has two pages under one tab: the program editor (where the tab lands)
 * and the v7 ledger / movement changes. They share the in-page tabs below.
 */
export const TRAINING_TABS: Tab[] = [
  { href: "/settings/training/program", label: "Program", what: "Edit day types, exercises, sets, warmups, setup; every save is a new program version." },
  { href: "/settings/training/exercises", label: "Exercises", what: "\"How I do it\" in your words per exercise; a real technique change starts a new baseline." },
  { href: "/settings/training", label: "Ledger & changes", what: "Which muscles each exercise counts for (v7 Part 4), limiter questions, form resets, probes." },
];

/** The section a path belongs to (Today for "/" and anything unmatched). */
export function sectionFor(path: string): Section {
  return SECTIONS.find((s) => s.match.some((m) => path === m || path.startsWith(m.endsWith("/") ? m : m + "/"))) ?? SECTIONS[0];
}
