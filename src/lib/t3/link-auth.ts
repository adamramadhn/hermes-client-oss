/**
 * Bearer auth untuk POST /api/t3/link (agent Hermes mendaftarkan link sesi→thread T3).
 * Token TERPISAH dari token widget: berkas mode 0600 dibaca per permintaan (rotasi =
 * tulis ulang berkas, tanpa restart). Gagal-tertutup: berkas hilang/kosong/tak
 * terbaca → permintaan ditolak (tanpa fallback ke publik). Nilai token tidak pernah
 * dicatat atau dikembalikan.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";

import { vaultDir } from "@/lib/vault/paths";
import { bearerMatches } from "@/lib/widget/auth";

/** <HERMES_HOME>/vault/t3-link-token (T3_LINK_TOKEN_FILE menimpanya). Dihitung per panggilan. */
export function defaultT3LinkTokenFile(): string {
  return path.join(vaultDir(), "t3-link-token");
}

/** Baca berkas token (di-trim); null bila hilang/tak terbaca/kosong. */
export async function readT3LinkToken(file?: string): Promise<string | null> {
  try {
    // HERMES_HOME tidak sah → melempar di sini → null (tanpa token, semua permintaan ditolak).
    file ??= process.env.T3_LINK_TOKEN_FILE?.trim() || defaultT3LinkTokenFile();
    const value = (await readFile(file, "utf8")).trim();
    return value || null;
  } catch {
    return null;
  }
}

const NO_STORE = { "Cache-Control": "no-store" };

/**
 * null = lolos. Selain itu Response penolak: 503 bila token tidak terkonfigurasi
 * (berkas hilang/kosong/tak terbaca), 401 bila header tidak cocok.
 */
export async function guardT3Link(
  request: Request,
  readToken: () => Promise<string | null> = readT3LinkToken
): Promise<Response | null> {
  const expected = await readToken();
  if (!expected) {
    return Response.json({ ok: false, reason: "token_unavailable" }, { status: 503, headers: NO_STORE });
  }
  if (!bearerMatches(request.headers.get("authorization"), expected)) {
    return Response.json({ ok: false, reason: "unauthorized" }, { status: 401, headers: NO_STORE });
  }
  return null;
}
