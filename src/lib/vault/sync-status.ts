/**
 * Is the Obsidian sync still running? The Windows task syncs every day at 2:15 PM (6:30 AM before Nov 29) and at sign-in,
 * and each sync stamps its key's last_used_at. If no live key has synced for 48 hours, Today shows
 * a banner. No live keys = the vault isn't set up: no banner. Pure; tested in test/vault.test.ts.
 */
export const VAULT_STALE_HOURS = 48;

export interface VaultKeyRow { created_at: string; last_used_at: string | null; revoked_at: string | null }

/** The last sync (or the key's creation, if it never synced) when it's older than 48 h; else null. */
export function vaultSyncStale(keys: VaultKeyRow[], nowMs: number): { since: string; never: boolean } | null {
  const live = keys.filter((k) => !k.revoked_at);
  if (!live.length) return null;
  const used = live.flatMap((k) => (k.last_used_at ? [k.last_used_at] : [])).sort().at(-1);
  const since = used ?? live.map((k) => k.created_at).sort().at(-1)!;
  return nowMs - new Date(since).getTime() > VAULT_STALE_HOURS * 3600_000 ? { since, never: !used } : null;
}
