/**
 * KHUSUS SERVER. Konfigurasi /api/gw/t3/status, eksplisit lewat env (T5).
 *
 * Bawaan = perilaku lama (unit root): `t3` dari PATH lalu `/root/.local/bin/t3`, DB
 * `/root/.t3/userdata/statev2.sqlite`. Di bawah unit non-root `hermes-client` (user `hermes-pwa`)
 * keduanya tak terjangkau (ProtectHome), jadi unit memasang `T3_STATUS=off`: rute tidak menjalankan
 * apa pun dan setiap thread ber-status "unknown". `T3_BIN`/`T3_STATE_DB` (path absolut) menimpa
 * bawaan bila kelak ada jalur baca-saja yang terjangkau user PWA.
 */
import path from "node:path";

export const T3_FALLBACK_BIN = "/root/.local/bin/t3";
export const T3_DEFAULT_DB = "/root/.t3/userdata/statev2.sqlite";

export type T3StatusConfig = { enabled: false } | { enabled: true; bins: string[]; db: string };

const abs = (v: string | undefined) => {
  const t = v?.trim();
  return t && path.isAbsolute(t) && !t.includes("\0") ? t : null;
};

export function t3StatusConfig(env: Record<string, string | undefined> = process.env): T3StatusConfig {
  if ((env.T3_STATUS ?? "").trim().toLowerCase() === "off") return { enabled: false };
  const bin = abs(env.T3_BIN);
  // T3_BIN di-set tetapi tidak sah → nonaktif (bukan diam-diam kembali ke bawaan root).
  if (env.T3_BIN?.trim() && !bin) return { enabled: false };
  if (env.T3_STATE_DB?.trim() && !abs(env.T3_STATE_DB)) return { enabled: false };
  return { enabled: true, bins: bin ? [bin] : ["t3", T3_FALLBACK_BIN], db: abs(env.T3_STATE_DB) ?? T3_DEFAULT_DB };
}
