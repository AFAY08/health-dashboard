"use server";
/** Settings > Obsidian: create and revoke read-only vault sync keys. */
import { revalidate } from "@/lib/cache";
import { check } from "@/lib/db";
import { str } from "@/lib/forms";
import { ownerDb } from "@/lib/supabase/server";
import { hashVaultKey, newVaultKey } from "@/lib/vault/keys";

export interface KeyState { key?: string; vault?: string; error?: string }

/** Makes a key and returns it once (only its hash is stored). */
export async function createVaultKey(_prev: KeyState, f: FormData): Promise<KeyState> {
  const db = await ownerDb();
  const vault = str(f, "vault").trim() || "C:\\Users\\you\\vault";
  if (/["`$\r\n]/.test(vault)) return { error: "The vault path can't contain quotes, $ or backticks." };
  const label = (str(f, "label").trim() || "Desktop").slice(0, 60);
  const key = newVaultKey();
  const { error } = await db.from("vault_keys").insert({ key_hash: hashVaultKey(key), label });
  if (error) return { error: error.message };
  revalidate("/settings/obsidian");
  return { key, vault };
}

export async function revokeVaultKey(f: FormData) {
  const db = await ownerDb();
  const id = str(f, "id");
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new Error("bad key id");
  check((await db.from("vault_keys").update({ revoked_at: new Date().toISOString() }).eq("id", id)).error);
  revalidate("/settings/obsidian");
}
