import "server-only";
import type { Db } from "../db";
import { VAULT_ROOT } from "../coach/vault";
import { buildVault } from "../coach/vault-load";
import { SOURCES } from "../ingest/sources";
import { DOCS_ROOT, loadProjectDocs } from "./docs";
import { FEATURES_PATH, featuresPage } from "./features";
import { localToday } from "../time";
import { zipFiles } from "./zip";

/** Top-level folders a vault writer may create or overwrite. Everything else in the vault is the lifter's. */
export const VAULT_ROOTS = [VAULT_ROOT, DOCS_ROOT] as const;

/** Everything the desktop vault gets: the coach's record, the project docs, and the generated Features page. */
export async function vaultBundle(db: Db) {
  const docs = loadProjectDocs();
  const features = featuresPage({ docs, feeds: SOURCES.map((x) => ({ kind: x.kind, folderEnv: x.folderEnv })), generatedAt: new Date().toISOString() });
  const out: Record<string, string> = { ...(await buildVault(db)), ...docs, [FEATURES_PATH]: features };
  return out;
}

export function zipResponse(files: Record<string, string>) {
  const day = localToday();
  return new Response(Buffer.from(zipFiles(files)), {
    headers: {
      "content-type": "application/zip",
      "content-disposition": `attachment; filename="coach-vault-${day}.zip"`,
      "cache-control": "no-store",
    },
  });
}
