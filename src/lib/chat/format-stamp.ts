/**
 * Chat-bubble timestamp (WhatsApp-style, absolute so it never goes stale):
 *   today        → "14:05"
 *   yesterday    → "Kemarin 14:05"
 *   older, same year → "27/11 14:05"
 *   other year   → "27/11/25 14:05"
 * Local time, 24h. Returns "" for a missing/invalid epoch so callers can omit
 * the stamp instead of rendering "Invalid Date".
 */
export function formatStamp(ts: number | null | undefined, now: number = Date.now()): string {
  if (typeof ts !== "number" || !Number.isFinite(ts) || ts <= 0) return "";
  const date = new Date(ts);
  if (Number.isNaN(date.getTime())) return "";
  const hhmm = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  const today = new Date(now);
  const days = Math.round((startOfDay(today) - startOfDay(date)) / 86_400_000);
  // Future (clock skew) counts as today.
  if (days <= 0) return hhmm;
  if (days === 1) return `Kemarin ${hhmm}`;
  const dm = `${pad(date.getDate())}/${pad(date.getMonth() + 1)}`;
  if (date.getFullYear() === today.getFullYear()) return `${dm} ${hhmm}`;
  return `${dm}/${pad(date.getFullYear() % 100)} ${hhmm}`;
}

/** Full local date-time for the `title`/`dateTime` attributes. */
export function stampIso(ts: number | null | undefined): string | undefined {
  if (typeof ts !== "number" || !Number.isFinite(ts) || ts <= 0) return undefined;
  const date = new Date(ts);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

function startOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}
