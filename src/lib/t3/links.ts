/**
 * SERVER-ONLY: session→T3-thread links, persisted in the PWA vault
 * (<HERMES_HOME>/vault/pwa-t3-links.json, mode 0600 — same pattern as
 * pwa-push-subs.json; src/lib/vault/paths.ts). The Hermes AGENT registers a link after it starts a
 * T3 thread (`t3 thread start`); the PWA only ever READS T3 state.
 *
 * File shape: { version: 1, links: [{ session_id, thread_id, title?, linked_at }] }
 * Several threads may be linked to one session; a thread links to one session.
 */
import { chmod, mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import path from "node:path";

import { vaultDir } from "@/lib/vault/paths";

/** Dihitung per panggilan: HERMES_HOME tidak sah → operasi gagal, bukan import modul yang meledak. */
export function t3LinksPath(): string {
  return path.join(vaultDir(), "pwa-t3-links.json");
}

/** `mcp:<uuid>` (agent-created) or bare `<uuid>`; hex + dashes only — this
 * string is embedded into fixed-arg exec calls, so strictness is safety. */
const THREAD_ID_PATTERN = /^(?:mcp:)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isValidThreadId(threadId: string): boolean {
  return THREAD_ID_PATTERN.test(threadId.trim());
}

export interface T3Link {
  session_id: string;
  thread_id: string;
  title?: string;
  linked_at: string;
}

interface LinksFile {
  version: 1;
  links: T3Link[];
}

async function readLinksFile(): Promise<LinksFile> {
  try {
    const raw = await readFile(t3LinksPath(), "utf8");
    const parsed = JSON.parse(raw) as Partial<LinksFile>;
    if (!Array.isArray(parsed.links)) return { version: 1, links: [] };
    return {
      version: 1,
      links: parsed.links.filter(
        (link) => link && typeof link.session_id === "string" && typeof link.thread_id === "string"
      ),
    };
  } catch {
    return { version: 1, links: [] }; // missing/corrupt → empty (never crash the route)
  }
}

/**
 * Atomik dan tahan crash: tmp baru (O_EXCL, 0600) → tulis → fsync → rename → fsync direktori.
 * Direktori vault dipaksa 0700 walau sudah ada (mkdir dengan mode tidak mengubah direktori yang sudah
 * ada). Pembaca tidak pernah melihat berkas setengah jadi; berkas lama (termasuk symlink) DIGANTI
 * oleh rename, bukan diikuti atau ditimpa isinya.
 */
let tmpSeq = 0;
async function writeLinksFile(file: LinksFile): Promise<void> {
  const target = t3LinksPath();
  const dir = path.dirname(target);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700);
  const tmp = `${target}.${process.pid}.${++tmpSeq}.tmp`;
  try {
    const fh = await open(tmp, "wx", 0o600);
    try {
      await fh.writeFile(`${JSON.stringify(file, null, 2)}\n`, "utf8");
      await fh.sync();
    } finally {
      await fh.close();
    }
    await chmod(tmp, 0o600);
    await rename(tmp, target);
  } catch (e) {
    await unlink(tmp).catch(() => undefined);
    throw e;
  }
  const dh = await open(dir, "r");
  try {
    await dh.sync();
  } finally {
    await dh.close();
  }
}

/** All thread ids linked to a session, most recently linked last. */
export async function linksForSession(sessionId: string): Promise<T3Link[]> {
  const file = await readLinksFile();
  return file.links.filter((link) => link.session_id === sessionId);
}

/**
 * Upper bound on stored links. POST /api/t3/link is guarded by its own bearer token (the
 * Hermes agent calls it from loopback; docs/auth-rute.md); still cap the
 * file so a buggy or compromised caller cannot grow it unbounded.
 * Oldest entries are dropped first.
 */
export const MAX_T3_LINKS = 500;

/** Register (or refresh) one session→thread link. Idempotent per pair. */
export async function addLink(sessionId: string, threadId: string, title?: string): Promise<T3Link[]> {
  const file = await readLinksFile();
  const cleanTitle = typeof title === "string" && title.trim() ? title.trim().slice(0, 200) : undefined;
  const existing = file.links.findIndex(
    (link) => link.session_id === sessionId && link.thread_id === threadId
  );
  const entry: T3Link = {
    session_id: sessionId,
    thread_id: threadId,
    ...(cleanTitle ? { title: cleanTitle } : {}),
    linked_at: new Date().toISOString(),
  };
  if (existing >= 0) file.links[existing] = entry;
  else file.links.push(entry);
  if (file.links.length > MAX_T3_LINKS) file.links.splice(0, file.links.length - MAX_T3_LINKS);
  await writeLinksFile(file);
  return file.links.filter((link) => link.session_id === sessionId);
}
