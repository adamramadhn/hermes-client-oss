/**
 * Payload push approval. Payload Web Push memang terenkripsi ke browser, tetapi
 * judul/isi tampil di layar kunci. Karena itu isinya hanya ID Cairn (APR-n,
 * PRJ-n), angka, dan kata tetap: tanpa nama proyek, kartu, task, atau catatan.
 * `assertSafePayload` memeriksa ulang setiap payload tepat sebelum dikirim.
 */
import type { PushPayload } from "@/lib/push/send";

export type PushKind = "baru" | "ringkasan" | "pengingat";

export interface SafePayload extends PushPayload {
  title: string;
  message: string;
  url: "/ledger";
  tag: string;
  priority: 4;
  tags: ["warning"] | ["bell"];
}

const MAX_LISTED = 5;
/** Juga dipakai sebagai header Web Push `Topic` (≤ 32 karakter base64url). */
export const TAG_RE = /^apr-[A-Za-z0-9-]{1,28}$/;
export const REMINDER_TAG = "apr-pengingat";

const nomor = (id: string) => Number(id.slice(id.indexOf("-") + 1));
export const byIdNumber = (a: string, b: string) => nomor(a) - nomor(b);

function listed(items: string[]): string {
  const shown = items.slice(0, MAX_LISTED).join(", ");
  return items.length > MAX_LISTED ? `${shown} (+${items.length - MAX_LISTED})` : shown;
}

/** Tag grup: satu approval → apr-APR-n; ringkasan → apr-r-<ID terkecil>. */
export function groupTag(ids: readonly string[]): string {
  const sorted = [...ids].sort(byIdNumber);
  return sorted.length === 1 ? `apr-${sorted[0]}` : `apr-r-${sorted[0]}`;
}

export function newApprovalPayload(id: string, project: string): SafePayload {
  return { title: `Approval baru · ${id}`, message: project, url: "/ledger", tag: groupTag([id]), priority: 4, tags: ["warning"] };
}

export function summaryPayload(ids: readonly string[]): SafePayload {
  const sorted = [...ids].sort(byIdNumber);
  return {
    title: `Approval baru · ${sorted.length} menunggu`,
    message: listed(sorted),
    url: "/ledger",
    tag: groupTag(sorted),
    priority: 4,
    tags: ["warning"],
  };
}

export function reminderPayload(items: readonly { id: string; umur: string }[]): SafePayload {
  const sorted = [...items].sort((a, b) => byIdNumber(a.id, b.id));
  return {
    title: `Pengingat · ${sorted.length} approval menunggu`,
    message: listed(sorted.map((i) => `${i.id} (${i.umur})`)),
    url: "/ledger",
    tag: REMINDER_TAG,
    priority: 4,
    tags: ["bell"],
  };
}

const KEYS = ["message", "priority", "tag", "tags", "title", "url"];

// Templat persis: tidak ada tempat untuk teks bebas (nama proyek/klien, kartu, catatan).
const APR = "APR-[1-9]\\d{0,9}";
const PRJ = "PRJ-[1-9]\\d{0,9}";
const UMUR = "(?:<1 jam|[1-9]\\d{0,3} jam|[1-9]\\d{0,3} hr \\d{1,2} jam)";
const SISA = "(?: \\(\\+[1-9]\\d{0,5}\\))?";
const TEMPLATES: readonly { title: RegExp; message: RegExp; tags: string }[] = [
  { title: new RegExp(`^Approval baru · ${APR}$`), message: new RegExp(`^${PRJ}$`), tags: "warning" },
  { title: /^Approval baru · [1-9]\d{0,5} menunggu$/, message: new RegExp(`^${APR}(?:, ${APR}){0,4}${SISA}$`), tags: "warning" },
  {
    title: /^Pengingat · [1-9]\d{0,5} approval menunggu$/,
    message: new RegExp(`^${APR} \\(${UMUR}\\)(?:, ${APR} \\(${UMUR}\\)){0,4}${SISA}$`),
    tags: "bell",
  },
];

/** Melempar bila payload tidak persis salah satu templat yang diizinkan. */
export function assertSafePayload(p: unknown): asserts p is SafePayload {
  const fail = (why: string): never => {
    throw new Error(`payload push ditolak: ${why}`);
  };
  if (!p || typeof p !== "object" || Array.isArray(p)) fail("bukan objek");
  const o = p as Record<string, unknown>;
  if (Object.keys(o).sort().join() !== KEYS.join()) fail("field tidak diizinkan");
  if (o.url !== "/ledger") fail("url");
  if (typeof o.tag !== "string" || !TAG_RE.test(o.tag)) fail("tag");
  if (o.priority !== 4) fail("priority");
  if (!Array.isArray(o.tags) || o.tags.length !== 1) fail("tags");
  if (typeof o.title !== "string" || typeof o.message !== "string") fail("teks");
  const t = TEMPLATES.find((x) => x.title.test(o.title as string));
  if (!t) fail("title di luar templat");
  if (!t!.message.test(o.message as string)) fail("message di luar templat");
  if ((o.tags as unknown[])[0] !== t!.tags) fail("tags");
}
