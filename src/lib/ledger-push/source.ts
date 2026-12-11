/**
 * KHUSUS SERVER. Sumber kejadian pemantau: GET /ledger/approvals?status=waiting
 * dengan token agent (CAIRN_TOKEN_WATCH).
 *
 * Hanya tiga field yang keluar dari modul ini: id (APR-n), project (PRJ-n), dan
 * dibuat. Kartu, task, catatan, jenis, dan isi lain dibuang di sini sehingga tidak
 * bisa ikut ke state, log, atau payload push.
 */
import { createCairnClient, type CairnClient } from "@/lib/ledger/upstream";
import type { LedgerError } from "@/lib/ledger/types";

import { TOKEN_ENV, type WatchConfig } from "@/lib/ledger-push/config";

export interface WaitingApproval {
  id: string;
  project: string;
  /** ISO 8601 dari Cairn; bersama `id` menjadi kunci dedupe (tahan ID dipakai ulang setelah restore). */
  dibuat: string;
}

export type WaitingResult =
  | { ok: true; approvals: WaitingApproval[]; dibuang: number }
  | { ok: false; error: LedgerError };

export const ACTOR = "hermes-client-push";
const APR_RE = /^APR-[1-9]\d{0,9}$/;
const PRJ_RE = /^PRJ-[1-9]\d{0,9}$/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/;

export function watchClient(config: Pick<WatchConfig, "url" | "token">, fetchImpl?: typeof fetch): CairnClient {
  return createCairnClient(
    { url: config.url, token: config.token, tokenEnv: TOKEN_ENV, tokenRole: "agent" },
    { actor: ACTOR, fetch: fetchImpl }
  );
}

/** Satu baris mentah Cairn → WaitingApproval, atau null bila bentuknya tak terduga. */
export function toWaiting(row: unknown): WaitingApproval | null {
  if (!row || typeof row !== "object") return null;
  const r = row as Record<string, unknown>;
  if (r.status !== "waiting") return null;
  const { id, project, dibuat } = r;
  if (typeof id !== "string" || !APR_RE.test(id)) return null;
  if (typeof project !== "string" || !PRJ_RE.test(project)) return null;
  if (typeof dibuat !== "string" || !ISO_RE.test(dibuat) || Number.isNaN(Date.parse(dibuat))) return null;
  return { id, project, dibuat };
}

/**
 * Daftar approval yang menunggu. Respons bukan array → error (fail closed: state
 * tidak disentuh). Baris yang bentuknya salah dibuang dan dihitung, bukan
 * menggagalkan seluruh siklus. ID ganda hanya diambil sekali.
 */
export async function fetchWaiting(client: CairnClient): Promise<WaitingResult> {
  const r = await client.get<unknown>("/ledger/approvals?status=waiting");
  if (!r.ok) return r;
  if (!Array.isArray(r.data)) return { ok: false, error: { kind: "upstream", pesan: "respons approval Cairn bukan array" } };
  const seen = new Set<string>();
  const approvals: WaitingApproval[] = [];
  let dibuang = 0;
  for (const row of r.data) {
    const a = toWaiting(row);
    if (!a || seen.has(a.id)) {
      dibuang += 1;
      continue;
    }
    seen.add(a.id);
    approvals.push(a);
  }
  return { ok: true, approvals, dibuang };
}
