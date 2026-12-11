import { tampil, tampilParagraf } from "@/lib/ledger/escape";
import { RE_TASK, strukturKartu, type StrukturKartu } from "@/lib/ledger/kartu-seneschal";
import { VERSI } from "@/lib/ledger/versi";
import type {
  CairnApproval,
  CairnDigest,
  CairnPending,
  CairnTask,
  Gerbang,
  JenisApproval,
  Keputusan,
  PeranPembuat,
  Section,
} from "@/lib/ledger/types";

/**
 * Kartu approval berformat tetap. `kartu` di Cairn bebas (string atau objek);
 * kunci yang dibaca mengikuti seneschal docs/kartu-approval.md:
 * keputusan, konteks, opsi, dampak, digest, pending_terkait. Pemetaan toleran:
 * kunci yang hilang / bertipe salah menjadi null (UI menulis "tidak diisi").
 *
 * Kartu Seneschal (dibuat `system` atau memuat kunci terstruktur) divalidasi
 * KETAT di kartu-seneschal.ts → `struktur`; gagal → `tak-dikenal` (tanpa Setuju).
 *
 * SEMUA teks di model ini sudah di-escape (escape.ts): karakter kontrol, bidi,
 * zero-width, U+2028/2029, dll. tampil sebagai `\u{XXXX}`. Satu baris: `tampil`;
 * paragraf (konteks, dampak, digest): `tampilParagraf` (`\n` dipertahankan).
 */
export interface ApprovalCard {
  // ── Dari data Cairn (otoritatif; tidak bisa diubah agent lewat `kartu`) ──
  id: string;
  jenis: JenisApproval;
  task: string | null;
  /** Judul task dari daftar task Cairn; null bila tak ditemukan. */
  taskJudul: string | null;
  /** Pending milik approval (waiver `tunda`), dengan judul bila pending masih open. */
  pending: { id: string; judul: string | null } | null;
  gerbang: Gerbang | null;
  proyek: string;
  /** `versi` dari Cairn (16 heks) untuk dikirim balik saat memutuskan; null bila Cairn lama / bentuk tak dikenal. */
  versi: string | null;
  /** Approval ini sudah digantikan approval lebih baru: tidak boleh diputuskan. */
  digantikan: boolean;
  /** ID approval pengganti bila bentuknya dikenal (APR-n); null bila tak diketahui. */
  digantikanOleh: string | null;
  // ── Ditulis agent (isi `kartu`, tidak diverifikasi Cairn) ──
  digest: { teks: string | null; sumber: "kartu" | "otomatis" | "tak-tersedia" };
  keputusan: string | null;
  konteks: string | null;
  opsi: string[];
  dampak: string | null;
  pendingTerkait: string[];
  dibuat: string;
  // ── Seneschal (ML) ──
  /** Peran token pembuat dari Cairn (`dibuat_peran`); null = tak diketahui (Cairn lama / sebelum migrasi). */
  peran: PeranPembuat;
  /** Kunci terstruktur tervalidasi, atau `tak-dikenal` (tombol Setuju disembunyikan). */
  struktur: StrukturKartu;
}

const PENDING_ID = /^PND-\d+$/;
const APPROVAL_ID = /^APR-\d{1,12}$/;

function str(v: unknown): string | null {
  if (typeof v === "string") return tampil(v.trim()) || null;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  return null;
}

/** Batas daftar pada kartu bebas (opsi, pending_terkait): sisanya diabaikan. */
export const MAKS_DAFTAR_UMUM = 20;

function strList(v: unknown): string[] {
  if (Array.isArray(v)) return v.slice(0, MAKS_DAFTAR_UMUM).map(str).filter((s): s is string => s !== null);
  const s = str(v);
  return s ? [s] : [];
}

/**
 * Ringkasan otomatis 2 kalimat dari digest live Cairn (baris "Tujuan:" dan
 * "Kondisi:"), dipakai bila agent tidak mengisi `kartu.digest`.
 */
export function autoDigest(digest: string): string | null {
  const lines = digest
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  const pick = (prefix: string) => lines.find((l) => l.startsWith(prefix))?.slice(prefix.length).trim();
  const tujuan = pick("Tujuan:");
  const kondisi = pick("Kondisi:");
  const sentence = (s: string) => (/[.!?…]$/.test(s) ? s : `${s}.`);
  const parts = [tujuan, kondisi ? `Kondisi: ${kondisi}` : undefined].filter((s): s is string => !!s);
  if (parts.length === 0) return lines.length ? sentence(lines.slice(0, 2).join(" ")) : null;
  return parts.map(sentence).join(" ");
}

export interface CardContext {
  projectName: string | undefined;
  /** Judul task approval ini dari daftar task Cairn. */
  taskTitle?: string | undefined;
  digest: Section<CairnDigest> | undefined;
  openPending: readonly CairnPending[];
  /** Semua task Cairn (status warisan anak di snapshot kontrak). */
  tasks?: ReadonlyMap<string, CairnTask>;
  /** Posisi di daftar; dipakai sebagai ID cadangan bila ID approval tidak sah. */
  indeks?: number;
}

const JENIS: readonly JenisApproval[] = ["spec", "kontrak", "sensitif", "tunda"];
const GERBANG: readonly Gerbang[] = ["task", "rilis"];
const PERAN: readonly unknown[] = ["owner", "system", "agent", null];

/** Teks paragraf tak tepercaya (konteks/dampak/digest): toleran, di-escape, `\n` dipertahankan. */
function para(v: unknown): string | null {
  if (typeof v === "string") return tampilParagraf(v.trim()) || null;
  return str(v);
}

/**
 * Approval yang bentuk dasarnya tidak sah (ID, jenis, peran, …) tetap
 * menghasilkan kartu, tetapi `tak-dikenal`: tidak pernah melempar, tanpa Setuju.
 */
function kartuRusak(a: Partial<CairnApproval> | null, ctx: CardContext, alasan: string): ApprovalCard {
  const id = typeof a?.id === "string" && APPROVAL_ID.test(a.id) ? a.id : `tak-dikenal-${ctx.indeks ?? 0}`;
  return {
    id,
    jenis: a && JENIS.includes(a.jenis as JenisApproval) ? (a.jenis as JenisApproval) : "spec",
    task: typeof a?.task === "string" && RE_TASK.test(a.task) ? a.task : null,
    taskJudul: null,
    pending: null,
    gerbang: null,
    proyek: tampil(ctx.projectName ?? (typeof a?.project === "string" ? a.project : "proyek tak dikenal")),
    versi: null,
    digantikan: false,
    digantikanOleh: null,
    digest: { teks: null, sumber: "tak-tersedia" },
    keputusan: null,
    konteks: null,
    opsi: [],
    dampak: null,
    pendingTerkait: [],
    dibuat: typeof a?.dibuat === "string" ? tampil(a.dibuat) : "",
    peran: null,
    struktur: { kind: "tak-dikenal", alasan },
  };
}

export function toApprovalCard(a: CairnApproval, ctx: CardContext): ApprovalCard {
  try {
    if (!a || typeof a !== "object") return kartuRusak(null, ctx, "approval bukan objek");
    if (typeof a.id !== "string" || !APPROVAL_ID.test(a.id)) return kartuRusak(a, ctx, "ID approval tidak sah");
    if (!JENIS.includes(a.jenis)) return kartuRusak(a, ctx, "jenis approval tak dikenal");
    if (typeof a.project !== "string") return kartuRusak(a, ctx, "project tidak sah");
    if (a.task !== null && (typeof a.task !== "string" || !RE_TASK.test(a.task))) return kartuRusak(a, ctx, "task tidak sah");
    if (a.pending !== null && (typeof a.pending !== "string" || !PENDING_ID.test(a.pending))) return kartuRusak(a, ctx, "pending tidak sah");
    if (a.gerbang !== null && !GERBANG.includes(a.gerbang)) return kartuRusak(a, ctx, "gerbang tidak sah");
    if (a.dibuat_peran !== undefined && !PERAN.includes(a.dibuat_peran)) return kartuRusak(a, ctx, "dibuat_peran tak dikenal");
    return kartuSah(a, ctx);
  } catch {
    return kartuRusak(null, ctx, "bentuk approval tak dikenal");
  }
}

function kartuSah(a: CairnApproval, ctx: CardContext): ApprovalCard {
  const k: Record<string, unknown> =
    a.kartu && typeof a.kartu === "object" && !Array.isArray(a.kartu)
      ? (a.kartu as Record<string, unknown>)
      : {};
  const kartuString = typeof a.kartu === "string" ? str(a.kartu) : null;

  const fromKartu = para(k.digest);
  let digest: ApprovalCard["digest"];
  if (fromKartu) digest = { teks: fromKartu, sumber: "kartu" };
  else if (ctx.digest?.ok) {
    const raw = typeof ctx.digest.data?.digest === "string" ? autoDigest(ctx.digest.data.digest) : null;
    const teks = raw ? tampilParagraf(raw) : null;
    digest = teks ? { teks, sumber: "otomatis" } : { teks: null, sumber: "tak-tersedia" };
  } else digest = { teks: null, sumber: "tak-tersedia" };

  // Pending terkait: pending milik approval tunda + pending open yang menahan
  // task approval ini + yang disebut agent di kartu. Urut, tanpa duplikat.
  const terkait = new Set<string>();
  if (a.pending) terkait.add(a.pending);
  if (a.task) {
    for (const p of ctx.openPending) if (p.blocking_for === `task:${a.task}`) terkait.add(p.id);
  }
  for (const id of strList(k.pending_terkait)) if (PENDING_ID.test(id)) terkait.add(id);

  return {
    id: a.id,
    jenis: a.jenis,
    task: a.task,
    taskJudul: typeof ctx.taskTitle === "string" ? tampil(ctx.taskTitle.trim()) || null : null,
    pending: a.pending ? { id: a.pending, judul: judulPending(ctx.openPending.find((p) => p.id === a.pending)?.judul) } : null,
    gerbang: a.gerbang,
    proyek: tampil(ctx.projectName ?? a.project),
    versi: typeof a.versi === "string" && VERSI.test(a.versi) ? a.versi : null,
    digantikan: typeof a.digantikan_oleh === "string" && a.digantikan_oleh !== "",
    digantikanOleh: typeof a.digantikan_oleh === "string" && APPROVAL_ID.test(a.digantikan_oleh) ? a.digantikan_oleh : null,
    digest,
    keputusan: str(k.keputusan) ?? kartuString,
    konteks: para(k.konteks),
    opsi: strList(k.opsi),
    dampak: para(k.dampak),
    pendingTerkait: [...terkait].sort((x, y) => Number(x.slice(4)) - Number(y.slice(4))),
    dibuat: typeof a.dibuat === "string" ? tampil(a.dibuat) : "",
    peran: a.dibuat_peran ?? null,
    struktur: strukturKartu(a.jenis, a.kartu, a.dibuat_peran, { task: a.task, snapshot: a.anak, tasks: ctx.tasks ?? new Map() }),
  };
}

const judulPending = (j: unknown): string | null => (typeof j === "string" ? tampil(j.trim()) || null : null);

/** Catatan wajib untuk Tolak, dan untuk Setuju pada approval tunda (waiver). */
export function noteRequired(jenis: JenisApproval, keputusan: Keputusan): boolean {
  return keputusan === "tolak" || jenis === "tunda";
}

export const GERBANG_LABEL: Record<Gerbang, string> = {
  task: "Task (review)",
  rilis: "Rilis",
};

export const JENIS_LABEL: Record<JenisApproval, string> = {
  spec: "Spec",
  kontrak: "Kontrak",
  sensitif: "Sensitif",
  tunda: "Waiver (tunda)",
};

/** Label pembuat kartu (dari `dibuat_peran` Cairn, bukan dari isi kartu). */
export function peranLabel(peran: PeranPembuat): string {
  if (peran === "system") return "daemon Seneschal (system)";
  if (peran === "agent") return "agent";
  if (peran === "owner") return "owner";
  return "pembuat tak diketahui";
}

/** ID approval sah (bukan ID cadangan kartu rusak): syarat untuk memutuskan apa pun. */
export const idSah = (card: ApprovalCard): boolean => APPROVAL_ID.test(card.id);

/** Tombol Setuju hanya untuk kartu yang lolos validasi (bukan `tak-dikenal`). */
export const bolehSetuju = (card: ApprovalCard): boolean => idSah(card) && card.struktur.kind !== "tak-dikenal";

/** Keputusan ini boleh dikirim untuk kartu ini? Tolak: cukup ID sah. Setuju: juga bentuk kartu sah. */
export const setujuDiizinkan = (card: ApprovalCard, keputusan: Keputusan): boolean =>
  keputusan === "setuju" ? bolehSetuju(card) : idSah(card);
