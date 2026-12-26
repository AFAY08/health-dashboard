/**
 * A failed read is not an empty list (Start Here rule 2). Dashboard pages degrade instead of failing,
 * but they must log the failure and, where the page has a form that writes back what it read, refuse to
 * show that form (an empty form saved would overwrite the real values).
 *
 * Returns the names of the reads that failed, after logging each one.
 */
export function failedReads(where: string, results: Record<string, { error: { message: string } | null } | null | undefined>): string[] {
  const failed: string[] = [];
  for (const [name, r] of Object.entries(results)) {
    if (!r?.error) continue;
    console.error(`${where}: ${name}: ${r.error.message}`);
    failed.push(name);
  }
  return failed;
}
