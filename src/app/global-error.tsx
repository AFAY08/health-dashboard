"use client";

import { useEffect } from "react";
import { reloadOnceForStaleBuild } from "@/lib/stale-build";

/** Last resort when the app shell itself fails: its own document (no app styles reach it). */
export default function GlobalError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    console.error(error);
    reloadOnceForStaleBuild(error);
  }, [error]);
  return (
    <html lang="en">
      <body style={{ background: "#0b0f1e", color: "#e8ebf5", fontFamily: "system-ui, sans-serif", padding: 24 }}>
        <title>Didn&apos;t load</title>
        <h1 style={{ fontSize: 18 }}>The dashboard didn&apos;t load</h1>
        <p style={{ fontSize: 14, opacity: 0.8 }}>Usually a dropped connection. Nothing you saved is lost.</p>
        <button type="button" onClick={() => retry()} style={{ marginRight: 8, padding: "8px 14px" }}>Try again</button>
        <button type="button" onClick={() => window.location.reload()} style={{ padding: "8px 14px" }}>Reload</button>
      </body>
    </html>
  );
}
