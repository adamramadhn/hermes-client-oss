/**
 * KHUSUS SERVER. Lokasi vault PWA: `<HERMES_HOME>/vault` (berkas 600, direktori 700). SATU-SATUNYA
 * sumber path vault: push subs, state/status/lock pemantau ledger, link T3, token widget, rahasia
 * `/api/vault` semuanya lewat `vaultDir()`.
 *
 * Bawaan `/root/.hermes` = tata letak lama (PWA berjalan sebagai root; juga berlaku untuk deploy di
 * bawah unit root lama sebelum cutover T5). Unit non-root T5
 * (`deploy/systemd/hermes-client.service`) memasang `HERMES_HOME=/var/lib/hermes-pwa`
 * (StateDirectory milik user `hermes-pwa`).
 *
 * Gagal-tertutup: `HERMES_HOME` yang di-set tetapi tidak absolut, memuat NUL, atau bersegmen `..`
 * MELEMPAR (bukan diam-diam menjadi path relatif terhadap cwd). Kosong/spasi saja = tidak di-set.
 */
import path from "node:path";

export const DEFAULT_HERMES_HOME = "/root/.hermes";

export class HermesHomeError extends Error {
  constructor() {
    super("HERMES_HOME tidak sah (harus path absolut tanpa segmen '..' dan tanpa NUL)");
    this.name = "HermesHomeError";
  }
}

export function hermesHome(env: Record<string, string | undefined> = process.env): string {
  const raw = env.HERMES_HOME?.trim();
  if (!raw) return DEFAULT_HERMES_HOME;
  if (!path.isAbsolute(raw) || raw.includes("\0") || raw.split("/").includes("..")) throw new HermesHomeError();
  return path.normalize(raw);
}

export function vaultDir(env: Record<string, string | undefined> = process.env): string {
  return path.join(hermesHome(env), "vault");
}
