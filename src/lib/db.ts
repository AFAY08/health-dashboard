import type { SupabaseClient } from "@supabase/supabase-js";

/** Every query helper takes the client it should run as (user client: RLS; admin client: ingest/API). */
export type Db = SupabaseClient;

type Result<T> = { data: T; error: { message: string; code?: string } | null };

/** Await a Supabase call and throw on error. Use where an error means "stop". */
export async function must<T>(p: PromiseLike<Result<T>>): Promise<T> {
  const { data, error } = await p;
  if (error) throw new Error(error.message);
  return data;
}

/** Throw if a mutation returned an error. */
export function check(error: { message: string } | null | undefined): void {
  if (error) throw new Error(error.message);
}
