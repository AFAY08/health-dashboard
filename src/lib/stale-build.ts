/**
 * After a deploy, a page left open on the phone still runs the old build: its next server action or
 * code chunk can fail ("Failed to find Server Action", ChunkLoadError). A full reload fixes that, so
 * the error screens reload once on their own instead of leaving the owner on an error.
 */
const STALE = /Failed to find Server Action|Server Action .* was not found|ChunkLoadError|Loading (CSS )?chunk .* failed|Failed to fetch dynamically imported module|Importing a module script failed/i;

export function isStaleBuildError(e: unknown): boolean {
  const text = e instanceof Error ? `${e.name}: ${e.message}` : String(e ?? "");
  return STALE.test(text);
}

const KEY = "stale-build-reload-at";
/** Reload at most once a minute, so a real bug can't loop the page. Returns whether it reloaded. */
export function reloadOnceForStaleBuild(e: unknown, now = Date.now()): boolean {
  if (typeof window === "undefined" || !isStaleBuildError(e)) return false;
  try {
    const last = Number(window.sessionStorage.getItem(KEY) ?? 0);
    if (now - last < 60_000) return false;
    window.sessionStorage.setItem(KEY, String(now));
  } catch { return false; }
  window.location.reload();
  return true;
}
