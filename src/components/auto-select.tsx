"use client";
import type { ReactNode } from "react";

/**
 * A <select> that submits its form as soon as a new option is picked (GET filters and one-field
 * server-action forms alike): no Show/Save button. Give it `key={value}` where the page can change
 * the value, so it never shows a stale choice after navigation.
 */
export function AutoSubmitSelect({ children, ...props }: { children: ReactNode; id: string; name: string; defaultValue: string; className?: string; "aria-label"?: string }) {
  return <select {...props} onChange={(e) => e.currentTarget.form?.requestSubmit()}>{children}</select>;
}
