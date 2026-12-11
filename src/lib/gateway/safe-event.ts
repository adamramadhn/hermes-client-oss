/**
 * SERVER-ONLY. Menyaring teks galat di event WS gateway sebelum diteruskan
 * lewat SSE /api/gw/stream.
 *
 * Event gateway diteruskan apa adanya (delta, tool, approval, …). Hanya medan
 * GALAT yang disaring lewat safeGatewayReason — bentuk event tidak berubah:
 *  - `message.complete`: `error`, `failure_reason`, `warning` (UI menampilkan
 *    `error || failure_reason` sebagai toast saat status "error").
 *  - event bertipe `error` / `*.error`: `message`, `error`, `reason`, `detail`.
 *  - `message.complete` dengan `status: "error"`: baris `Details: …` di `text` /
 *    `rendered`. Gateway Hermes (tui_gateway turn_error_text) menaruh galat
 *    mentah provider di baris itu saat giliran gagal tanpa balasan.
 * Medan galat yang bukan string (objek/array, di luar kontrak gateway) diganti
 * string tersaring. Isi percakapan lain (teks balasan normal, output tool)
 * TIDAK disentuh: itu konten agen, bukan galat transport.
 *
 * Satu objek event dibagikan manager ke semua pelanggan SSE; hasil saring
 * di-cache per objek (WeakMap) agar disaring — dan dicatat ke log — sekali saja.
 */
import { redactGatewayToken, safeGatewayReason } from "@/lib/gateway/safe-reason";
import type { GatewayEvent } from "@/lib/gateway/types";

const MESSAGE_COMPLETE_FIELDS = ["error", "failure_reason", "warning"] as const;
const ERROR_EVENT_FIELDS = ["message", "error", "reason", "detail"] as const;

/** Satu baris; gateway meratakan detail ke satu baris. Linear (tanpa kuantifier bersarang). */
const DETAILS_LINE = /^([ \t]*Details:[ \t]*)(.*)$/gm;
const ERROR_TEXT_FIELDS = ["text", "rendered"] as const;

function scrubDetailsLines(text: string): string {
  return text.replace(DETAILS_LINE, (_m, prefix: string, detail: string) => `${prefix}${safeGatewayReason(detail, "")}`);
}

const cache = new WeakMap<GatewayEvent, GatewayEvent>();

function errorFields(type: string): readonly string[] | null {
  if (type === "message.complete") return MESSAGE_COMPLETE_FIELDS;
  if (type === "error" || type.endsWith(".error")) return ERROR_EVENT_FIELDS;
  return null;
}

/** Salinan event dengan medan galat tersaring; event lain dikembalikan apa adanya. */
export function sanitizeGatewayEvent(event: GatewayEvent): GatewayEvent {
  const fields = errorFields(typeof event.type === "string" ? event.type : "");
  const payload = event.payload;
  if (!fields || !payload || typeof payload !== "object" || Array.isArray(payload)) return event;
  const cached = cache.get(event);
  if (cached) return cached;

  const source = payload as Record<string, unknown>;
  const changes: Record<string, unknown> = {};
  let changed = false;
  const replace = (field: string, raw: string, safe: string) => {
    if (safe === raw) return;
    changes[field] = safe;
    changed = true;
    console.error(`[gw] ${event.type}.${field} disaring sebelum ke klien:`, redactGatewayToken(raw).slice(0, 2000));
  };
  for (const field of fields) {
    const raw = source[field];
    if (typeof raw === "string") {
      if (raw.trim()) replace(field, raw, safeGatewayReason(raw));
    } else if (raw !== null && typeof raw === "object") {
      let json: string;
      try {
        json = JSON.stringify(raw) ?? "";
      } catch {
        json = "";
      }
      replace(field, json, safeGatewayReason(json));
    }
  }
  if (event.type === "message.complete" && source.status === "error") {
    for (const field of ERROR_TEXT_FIELDS) {
      const raw = source[field];
      if (typeof raw === "string" && raw.includes("Details:")) replace(field, raw, scrubDetailsLines(raw));
    }
  }
  const result = changed ? { ...event, payload: { ...source, ...changes } } : event;
  cache.set(event, result);
  return result;
}
