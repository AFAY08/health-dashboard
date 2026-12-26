/** What a page shows while the server builds it: a spinner, so a tap always answers at once. */
export function PageLoading({ label = "Loading…" }: { label?: string }) {
  return (
    <div className="flex min-h-[50dvh] flex-col items-center justify-center gap-3 text-sm text-ink-2" role="status" aria-live="polite" aria-busy="true">
      <span className="spinner" aria-hidden />
      <span>{label}</span>
    </div>
  );
}
