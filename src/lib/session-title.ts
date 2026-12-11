/**
 * Default session-title helpers, shared by the server (create route) and the
 * client (auto-title guard). ONE place owns the "Sesi baru · …" shape so the
 * builder and the matcher can never drift apart.
 *
 * The gateway de-duplicates sessions by title, so every default title must be
 * unique: `Sesi baru · <d MMM HH:mm> · <hex4>` (Asia/Jakarta clock). The
 * auto-title flow treats a title matching this pattern as "user never named
 * this session" and replaces it once the first message lands.
 */

export const DEFAULT_TITLE_PREFIX = "Sesi baru";

const TITLE_TIME_ZONE = "Asia/Jakarta";

/**
 * Matches exactly what {@link buildDefaultSessionTitle} produces. A bare
 * "Sesi baru" (no stamp/suffix) is NOT a match on purpose: a session carrying
 * it was renamed by hand and must never be auto-titled.
 */
const DEFAULT_TITLE_PATTERN = /^Sesi baru\s*·\s*\d{1,2}\s[A-Za-z]{2,4}\s\d{2}:\d{2}\s*·\s*[0-9a-f]{3,8}$/;

/** True when the title is still the generated default ("user never renamed"). */
export function isDefaultSessionTitle(title: string | null | undefined): boolean {
  return DEFAULT_TITLE_PATTERN.test((title ?? "").trim());
}

function randomHex2(): string {
  const bytes = new Uint8Array(2);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** `Sesi baru · 27 Nov 19:04 · a1b2` — unique per create. */
export function buildDefaultSessionTitle(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("id-ID", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: TITLE_TIME_ZONE,
  }).formatToParts(now);
  const pick = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? "";
  const stamp = `${pick("day")} ${pick("month")} ${pick("hour")}:${pick("minute")}`;
  return `${DEFAULT_TITLE_PREFIX} · ${stamp} · ${randomHex2()}`;
}
