"use client";

import { useFormStatus } from "react-dom";

type Props = Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "type"> & { name?: string; value?: string };

/**
 * A form's submit button that shows it is working: while the form's server action runs, every
 * submit button in that form is disabled (no double taps) and the one that was tapped shows a
 * spinner. With `name`/`value` (Accept / Reject in one form), only the tapped one spins.
 */
export function SubmitButton({ children, className = "btn", name, value, disabled, ...rest }: Props) {
  const { pending, data } = useFormStatus();
  const mine = pending && (!name || data?.get(name) === value);
  return (
    <button {...rest} type="submit" name={name} value={value} className={className}
      disabled={disabled || pending} aria-busy={mine || undefined} data-pending={mine || undefined}>
      {mine ? <span className="spinner spinner-sm" aria-hidden /> : null}
      {children}
    </button>
  );
}
