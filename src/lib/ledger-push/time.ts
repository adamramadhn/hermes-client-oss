/**
 * Waktu murni untuk pemantau. Jam selalu disuntikkan (`now`), tidak pernah
 * `Date.now()` di logika, agar tes tidak bergantung pada waktu nyata.
 */
import { WIB_OFFSET_MIN, type QuietHours } from "@/lib/ledger-push/config";

export type Clock = () => Date;
export const systemClock: Clock = () => new Date();

/** Menit sejak 00:00 WIB (0–1439). Detik dibuang (dibulatkan ke bawah), bukan dibulatkan ke menit terdekat. */
export function wibMinuteOfDay(now: Date): number {
  const utcMin = Math.floor(now.getTime() / 60_000);
  return (((utcMin + WIB_OFFSET_MIN) % 1440) + 1440) % 1440;
}

/** Awal inklusif, akhir eksklusif; rentang boleh melewati tengah malam (22:00-07:00). */
export function inQuietHours(now: Date, quiet: QuietHours | null): boolean {
  if (!quiet) return false;
  const m = wibMinuteOfDay(now);
  return quiet.startMin < quiet.endMin ? m >= quiet.startMin && m < quiet.endMin : m >= quiet.startMin || m < quiet.endMin;
}

/** "<1 jam", "9 jam", "2 hr 3 jam" — dibulatkan ke bawah; waktu di masa depan → "<1 jam". */
export function ageLabel(since: string, now: Date): string {
  const ms = now.getTime() - Date.parse(since);
  const hours = Number.isFinite(ms) ? Math.floor(ms / 3_600_000) : 0;
  if (hours < 1) return "<1 jam";
  if (hours < 48) return `${hours} jam`;
  return `${Math.floor(hours / 24)} hr ${hours % 24} jam`;
}
