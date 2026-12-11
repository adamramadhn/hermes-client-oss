/**
 * SERVER-ONLY. Alasan galat gateway Hermes yang aman dikirim ke browser.
 *
 * `error.message` dari fetch/undici atau teks refusal gateway bisa memuat URL
 * gateway (`http://127.0.0.1:51763/...`), IP/port internal, atau — bila sebuah
 * pustaka menggemakan header — token. Semua alasan yang keluar dari
 * src/lib/gateway/* dan route /api/gw/* lewat sini: token disamarkan, alamat
 * internal disaring (sama dengan proxy ledger), stack trace (JS/Python) dan path
 * sistem dibuang, panjang dibatasi. Detail mentah cukup di log server.
 */
import { scrubInternal } from "@/lib/scrub-internal";

export const MAX_REASON_CHARS = 300;
/**
 * Batas teks mentah SEBELUM regex apa pun di sini. scrubInternal memotong ke
 * 2000 sendiri, tetapi stripSystemDetail berjalan lebih dulu (traceback Python
 * bisa lebih panjang dari 2000), jadi potong di sini agar semua pola tetap
 * dibatasi (tahan ReDoS / event loop tidak terblokir).
 */
export const MAX_RAW_REASON_CHARS = 20_000;

/** Kepala + ekor (baris pengecualian Python ada di akhir traceback panjang). */
function capRaw(text: string): string {
  if (text.length <= MAX_RAW_REASON_CHARS) return text;
  const half = MAX_RAW_REASON_CHARS / 2;
  return `${text.slice(0, half)}\n${text.slice(-half)}`;
}

function gatewayToken(): string {
  return (process.env.GATEWAY_TOKEN || "").trim();
}

const PATH_X = "[path disembunyikan]";
/** Path absolut di bawah root sistem umum (bukan rute API seperti `/api/x`), dan `~/…`. */
const SYSTEM_PATH =
  /(?<![\w/.~\]-])(?:\/(?:root|home|opt|var|etc|usr|tmp|srv|run|proc|sys|mnt|media|lib|lib64|bin|sbin|snap|dev|boot|private|Users)(?![\w.-])|~(?=\/))(?:\/(?:[^\s"'`<>()\[\],;]*[^\s"'`<>()\[\],;:.!?])?)?/g;
/** Baris frame stack JS: `    at fn (file:1:2)`, `    at file:1:2`, `    at fn (native)`. */
const JS_FRAME_START = /^[ \t]+at /;
const JS_FRAME_END = /(?::\d+:\d+\)?|\(native\)|<anonymous>\)?)[ \t]*$/;
/** Tanpa jangkar/kuantifier di depan: linear, juga cocok di tengah baris ("gagal: Traceback …"). */
const PY_TRACEBACK = /Traceback \(most recent call last\):/;

function isJsFrame(line: string): boolean {
  return JS_FRAME_START.test(line) && JS_FRAME_END.test(line);
}

/**
 * Buang stack trace: traceback Python diringkas ke baris pengecualian terakhir
 * (`ValueError: …`), frame JS (`at …`) dihapus. Lalu path sistem disamarkan.
 */
export function stripSystemDetail(text: string): string {
  let out = text;
  const tb = out.search(PY_TRACEBACK);
  if (tb >= 0) {
    // Teks sebelum "Traceback" (mis. "speak failed:") dipertahankan; isi traceback
    // diringkas ke baris pengecualian terakhir (`ValueError: …`). Baris kode
    // sumber dan frame selalu berindentasi, jadi tidak ikut.
    const prefix = out.slice(0, tb).trim();
    const lines = out.slice(tb).split("\n").map((line) => line.trimEnd()).filter((line) => line.trim());
    const last = [...lines].reverse().find((line) => !/^\s/.test(line) && !PY_TRACEBACK.test(line));
    out = [prefix, last ?? ""].filter(Boolean).join(" ");
  }
  out = out
    .split("\n")
    .filter((line) => !isJsFrame(line))
    .join("\n");
  // Nama direktori akar saja (`/run`, `/tmp`) bukan path yang bocor; hanya path bersubdirektori.
  return out.replace(SYSTEM_PATH, (m) => (m.startsWith("/") && !m.includes("/", 1) ? m : PATH_X));
}

/** Samarkan GATEWAY_TOKEN (untuk log server yang memuat teks galat mentah). */
export function redactGatewayToken(text: string): string {
  const token = gatewayToken();
  return token.length >= 4 ? text.split(token).join("[disembunyikan]") : text;
}

export function safeGatewayReason(raw: unknown, fallback = "gateway error"): string {
  if (typeof raw !== "string" || !raw.trim()) return fallback;
  // Stack dulu (traceback Python bisa melewati batas potong scrubInternal).
  let text = scrubInternal(stripSystemDetail(redactGatewayToken(capRaw(raw)))).trim();
  if (text.length > MAX_REASON_CHARS) text = `${text.slice(0, MAX_REASON_CHARS - 1)}…`;
  return text || fallback;
}

/** Alasan dari galat yang tertangkap (`catch (error)`). */
export function safeErrorReason(error: unknown, fallback = "gateway error"): string {
  return safeGatewayReason(error instanceof Error ? error.message : undefined, fallback);
}
