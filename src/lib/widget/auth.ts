/**
 * Bearer auth for the widget companion API (/api/widget/*). The expected
 * token lives in a mode-600 file read per request (rotation = rewrite the
 * file, no restart). The token value is NEVER logged or echoed.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";

import { vaultDir } from "@/lib/vault/paths";

/** <HERMES_HOME>/vault/pwa-widget-token (WIDGET_TOKEN_FILE menimpanya). Dihitung per panggilan. */
export function defaultWidgetTokenFile(): string {
  return path.join(vaultDir(), "pwa-widget-token");
}

/** Extract the bearer credential from an Authorization header (null if absent/malformed). */
export function parseBearer(header: string | null | undefined): string | null {
  if (!header) return null;
  const match = /^Bearer[ \t]+(\S+)[ \t]*$/i.exec(header.trim());
  return match ? match[1] : null;
}

function digest(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

/**
 * Constant-time check of the presented header against the expected token.
 * An empty/missing expected token never authorizes anything.
 */
export function bearerMatches(header: string | null | undefined, expected: string | null | undefined): boolean {
  const want = (expected ?? "").trim();
  if (!want) return false;
  const got = parseBearer(header);
  if (!got) return false;
  return timingSafeEqual(digest(got), digest(want));
}

/** Read the token file (trimmed); null when missing/unreadable/empty. */
export async function readWidgetToken(path?: string): Promise<string | null> {
  try {
    // HERMES_HOME tidak sah → melempar di sini → null (tanpa token, semua permintaan widget ditolak).
    path ??= process.env.WIDGET_TOKEN_FILE?.trim() || defaultWidgetTokenFile();
    const value = (await readFile(path, "utf8")).trim();
    return value || null;
  } catch {
    return null;
  }
}
