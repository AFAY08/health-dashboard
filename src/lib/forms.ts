/** Reading FormData in server actions. */

/** Trimmed string; "" when missing. */
export const str = (f: FormData, key: string) => String(f.get(key) ?? "").trim();

/** Trimmed string or null when blank. */
export const optStr = (f: FormData, key: string) => str(f, key) || null;

/** Number, or null when the field is missing or blank. NaN when it isn't a number. */
export const optNum = (f: FormData, key: string) => (f.get(key) ? Number(f.get(key)) : null);
