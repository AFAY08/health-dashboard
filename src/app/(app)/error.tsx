"use client";

import { useEffect } from "react";
import { reloadOnceForStaleBuild } from "@/lib/stale-build";

/**
 * A page that fails to load shows this inside the nav, with Try again (re-fetches the page),
 * instead of Next's blank "Application error". A page left open across a deploy reloads itself once.
 */
export default function PageError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    console.error(error);
    reloadOnceForStaleBuild(error);
  }, [error]);
  return (
    <main className="mx-auto mt-16 max-w-sm">
      <div className="card flex flex-col gap-3">
        <h1 className="text-lg font-bold">This page didn&apos;t load</h1>
        <p className="text-sm text-ink-2">Usually a dropped connection. Nothing you saved is lost.</p>
        <div className="flex gap-2">
          <button type="button" className="btn btn-primary" onClick={() => retry()}>Try again</button>
          <button type="button" className="btn btn-ghost" onClick={() => window.location.reload()}>Reload</button>
        </div>
      </div>
    </main>
  );
}
