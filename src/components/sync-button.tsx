"use client";

import { useFormStatus } from "react-dom";

export function SyncButton() {
  const { pending } = useFormStatus();
  return (
    <button className="btn btn-primary" type="submit" disabled={pending} aria-live="polite">
      {pending ? "Syncing… (up to a minute)" : "Sync now"}
    </button>
  );
}
