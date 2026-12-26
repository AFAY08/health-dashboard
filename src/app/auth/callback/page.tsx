"use client";
import { useEffect, useRef, useState } from "react";
import { parseCallback } from "@/lib/auth/callback";
import { finishSignIn } from "./actions";

/**
 * Where the emailed sign-in link lands. The tokens arrive in the URL fragment, which only the
 * browser can read, so this page reads it, hands it to the server (which sets the session cookie)
 * and goes home. Works in whatever browser the email app opens (ADR-025).
 */
export default function AuthCallback() {
  const [error, setError] = useState<string | null>(null);
  const started = useRef(false);
  useEffect(() => {
    // Once only: the link is single-use, and the address is cleaned right after reading it.
    if (started.current) return;
    started.current = true;
    const p = parseCallback(window.location.search, window.location.hash);
    // Drop the tokens from the address bar and history right away.
    window.history.replaceState(null, "", "/auth/callback");
    finishSignIn(p).then((err) => {
      if (err) setError(err);
      else window.location.replace("/");
    }, () => setError("Couldn't reach the server. Check your connection and open the link again."));
  }, []);
  return (
    <main className="mx-auto flex min-h-dvh max-w-sm flex-col justify-center px-4">
      <div className="card !p-7 text-sm">
        {error ? (
          <>
            <p className="chip chip-bad">{error}</p>
            <a className="btn btn-primary mt-4 inline-block" href="/login">Back to sign in</a>
          </>
        ) : <p>Signing you in…</p>}
      </div>
    </main>
  );
}
