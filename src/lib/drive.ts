import "server-only";
import { JWT } from "google-auth-library";

export interface DriveFile {
  id: string;
  name: string;
  md5Checksum?: string;
  modifiedTime: string;
  mimeType: string;
}

let client: JWT | null = null;

function auth(): JWT {
  if (client) return client;
  const raw = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
  if (!raw) throw new Error("GOOGLE_SERVICE_ACCOUNT_JSON is not set");
  const key = JSON.parse(raw) as { client_email: string; private_key: string };
  client = new JWT({
    email: key.client_email,
    key: key.private_key,
    scopes: ["https://www.googleapis.com/auth/drive.readonly"],
  });
  return client;
}

async function driveFetch(url: string): Promise<Response> {
  const { token } = await auth().getAccessToken();
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) {
    throw new Error(`Drive ${res.status} ${res.statusText}: ${(await res.text()).slice(0, 300)}`);
  }
  return res;
}

/** Files directly inside a folder, optionally only those modified after a time. */
export async function listFolder(folderId: string, modifiedAfter?: string): Promise<DriveFile[]> {
  const q = [`'${folderId}' in parents`, "trashed = false"];
  if (modifiedAfter) q.push(`modifiedTime > '${modifiedAfter}'`);
  const files: DriveFile[] = [];
  let pageToken: string | undefined;
  do {
    const params = new URLSearchParams({
      q: q.join(" and "),
      fields: "nextPageToken, files(id, name, md5Checksum, modifiedTime, mimeType)",
      pageSize: "1000",
      orderBy: "modifiedTime",
      supportsAllDrives: "true",
      includeItemsFromAllDrives: "true",
    });
    if (pageToken) params.set("pageToken", pageToken);
    const res = await driveFetch(`https://www.googleapis.com/drive/v3/files?${params}`);
    const body = (await res.json()) as { files: DriveFile[]; nextPageToken?: string };
    files.push(...body.files);
    pageToken = body.nextPageToken;
  } while (pageToken);
  return files;
}

export async function downloadText(fileId: string): Promise<string> {
  const res = await driveFetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`,
  );
  return res.text();
}
