import "server-only";
import { revalidatePath, revalidateTag, unstable_cache, updateTag } from "next/cache";

/**
 * Cross-request cache for the dashboard's heavy loads (the coach context takes 2-4 s to load and
 * build on production; every page that shows coach data paid it on every visit).
 * ADR-035: the data stays in this server instance's memory, keyed by a small *data version* that
 * lives in Next's shared data cache under the tag `DATA_TAG`. Every write expires that tag (server
 * actions with `updateTag`, ingest and the coach submit with `revalidateTag(…, { expire: 0 })`), so
 * the next read gets a new version and loads fresh; nothing is ever served across a write.
 * The data itself is loaded with the caller's own client (the owner, RLS applies), never the admin key.
 */
export const DATA_TAG = "owner-data";

/** Safety net: even if some write path forgot to expire the tag, data is at most this old. */
const VERSION_TTL_S = 600;

const version = unstable_cache(async () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, ["owner-data-version"],
  { tags: [DATA_TAG], revalidate: VERSION_TTL_S });

/** The current data version, or null where Next's cache isn't available (tests, scripts): then nothing is cached. */
export async function dataVersion(): Promise<string | null> {
  try { return await version(); } catch { return null; }
}

const memo = new Map<string, { key: string; value: Promise<unknown> }>();

/**
 * `load()` once per data version and `key` (include the day), shared by every request this server
 * instance handles until a write. Concurrent callers share one load; a failed load is not kept.
 * Only for owner data on owner-only pages: the caller must have checked `requireOwner().owner`.
 */
export async function cachedLoad<T>(name: string, key: string, load: () => Promise<T>): Promise<T> {
  const v = await dataVersion();
  if (v === null) return load();
  const full = `${v}|${key}`;
  const hit = memo.get(name);
  if (hit && hit.key === full) return hit.value as Promise<T>;
  const value = load();
  memo.set(name, { key: full, value });
  value.catch(() => { if (memo.get(name)?.value === value) memo.delete(name); });
  return value;
}

/**
 * For server actions, in place of `revalidatePath`: the owner's write shows on the next render
 * (`updateTag` makes that render load fresh, not stale) and the page's router cache is cleared.
 */
export function revalidate(path: string, type?: "layout" | "page") {
  try { updateTag(DATA_TAG); } catch (e) { console.error("cache: updateTag", e instanceof Error ? e.message : e); }
  revalidatePath(path, type);
}

/** For route handlers that write (ingest, the coach submit): the next dashboard read loads fresh. Never throws. */
export function dataChanged() {
  try { revalidateTag(DATA_TAG, { expire: 0 }); } catch { /* outside a Next request (tests, scripts): nothing is cached there */ }
}
