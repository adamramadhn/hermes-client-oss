import { noteRequired } from "@/lib/ledger/card";
import { VERSI } from "@/lib/ledger/versi";
import { PESAN_VERSI_WAJIB } from "@/lib/ledger/types";
import type { CairnClient } from "@/lib/ledger/upstream";
import type {
  CairnApproval,
  CairnDigest,
  CairnPending,
  CairnProject,
  CairnQueueItem,
  CairnTask,
  DecisionResult,
  LedgerError,
  LedgerOverview,
  LedgerSummary,
  Section,
} from "@/lib/ledger/types";

type Result<T> = { ok: true; data: T } | { ok: false; error: LedgerError };

/** Format ID project Cairn; hanya ini yang boleh masuk path digest. */
export const PROJECT_ID = /^PRJ-\d+$/;

/**
 * Snapshot layar /ledger. Kegagalan sebagian tidak diam-diam:
 * - approval menunggu, project, atau task gagal → seluruh overview gagal;
 * - pending / antrean gagal → seksinya membawa error sendiri;
 * - digest satu project gagal → hanya digest itu yang "tak tersedia".
 */
export async function buildOverview(client: CairnClient, now: () => Date = () => new Date()): Promise<Result<LedgerOverview>> {
  const [approvals, projects, tasks, pending, queue] = await Promise.all([
    client.get<CairnApproval[]>("/ledger/approvals?status=waiting"),
    client.get<CairnProject[]>("/ledger/projects"),
    client.get<CairnTask[]>("/ledger/tasks"),
    client.get<CairnPending[]>("/ledger/pending?status=open"),
    client.get<CairnQueueItem[]>("/ledger/queue"),
  ]);
  if (!approvals.ok) return approvals;
  if (!projects.ok) return projects;
  if (!tasks.ok) return tasks;
  if (![approvals.data, projects.data, tasks.data].every(Array.isArray)) {
    return { ok: false, error: { kind: "upstream", pesan: "bentuk respons Cairn tak dikenal" } };
  }

  const projectIds = [...new Set(approvals.data.map((a) => a.project))];
  // ID dari data Cairn tetap divalidasi sebelum masuk path (encodeURIComponent
  // tidak meng-encode "." sehingga ".." bisa menggeser path).
  const digestList = await Promise.all(
    projectIds.map((id): Promise<Section<CairnDigest>> =>
      typeof id === "string" && PROJECT_ID.test(id)
        ? client.get<CairnDigest>(`/ledger/projects/${id}/digest`)
        : Promise.resolve({ ok: false, error: { kind: "upstream", pesan: "ID project tidak valid dari Cairn" } })
    )
  );
  const digests: Record<string, Section<CairnDigest>> = {};
  projectIds.forEach((id, i) => {
    digests[id] = digestList[i];
  });

  const list = <T>(s: Section<T[]>): Section<T[]> =>
    s.ok && !Array.isArray(s.data) ? { ok: false, error: { kind: "upstream", pesan: "bentuk respons Cairn tak dikenal" } } : s;

  return {
    ok: true,
    data: {
      fetchedAt: now().toISOString(),
      projects: projects.data,
      tasks: tasks.data,
      approvals: approvals.data,
      digests,
      pending: list(pending),
      queue: list(queue),
    },
  };
}

export async function buildSummary(client: CairnClient, now: () => Date = () => new Date()): Promise<Result<LedgerSummary>> {
  const r = await client.get<CairnApproval[]>("/ledger/approvals?status=waiting");
  if (!r.ok) return r;
  if (!Array.isArray(r.data)) return { ok: false, error: { kind: "upstream", pesan: "bentuk respons Cairn tak dikenal" } };
  return { ok: true, data: { fetchedAt: now().toISOString(), waiting: r.data.length } };
}

export function parseDecisionBody(
  body: unknown
): Result<{ keputusan: "setuju" | "tolak"; catatan: string | null; versi: string | null }> {
  const invalid = (pesan: string) => ({ ok: false as const, error: { kind: "validation" as const, pesan } });
  if (!body || typeof body !== "object") return invalid("body harus objek JSON");
  const { keputusan, catatan, versi } = body as Record<string, unknown>;
  if (keputusan !== "setuju" && keputusan !== "tolak") return invalid("keputusan harus setuju atau tolak");
  if (catatan !== undefined && catatan !== null && typeof catatan !== "string") return invalid("catatan harus teks");
  const note = typeof catatan === "string" ? catatan.trim() : "";
  if (note.length > 4000) return invalid("catatan maksimal 4000 karakter");
  if (versi !== undefined && (typeof versi !== "string" || !VERSI.test(versi))) {
    return invalid("versi harus 16 karakter heksadesimal (dari field versi approval)");
  }
  return { ok: true, data: { keputusan, catatan: note || null, versi: versi ?? null } };
}

/** Replay hanya bila keputusan + catatan identik DAN diputuskan oleh actor yang sama. */
const sameDecision = (a: CairnApproval, keputusan: string, catatan: string | null, actor: string) =>
  a.status === "decided" &&
  a.keputusan === keputusan &&
  (a.catatan ?? null) === catatan &&
  typeof a.diputuskan_oleh === "string" &&
  a.diputuskan_oleh === actor;

function conflictPesan(id: string, a: CairnApproval): string {
  if (a.status !== "decided") return `${id} sudah dibatalkan`;
  const oleh = typeof a.diputuskan_oleh === "string" && a.diputuskan_oleh ? a.diputuskan_oleh : "(tidak diketahui)";
  return `${id} sudah diputuskan oleh ${oleh} (${a.keputusan})`;
}

/** Approval sudah tidak waiting: 409 `bukan_waiting` (client memuat ulang daftar). */
const notWaiting = (id: string, a: CairnApproval) => ({
  ok: false as const,
  error: { kind: "conflict" as const, pesan: conflictPesan(id, a), aturan: "bukan_waiting" as const },
});

/**
 * Memutuskan approval. Idempotency-Key dari client diteruskan ke Cairn, yang
 * memakainya pada /decide (seneschal http/app.ts `idem()`: kunci + body sama →
 * respons tersimpan diputar ulang). Lapis tambahan di sini untuk kunci BERBEDA
 * (mis. dialog dibuka ulang, Cairn lama tanpa idem): bila approval sudah
 * diputuskan dengan keputusan + catatan yang sama OLEH actor yang sama, hasilnya
 * `replayed`. Selain itu 409 "sudah diputuskan oleh <actor>".
 * Aturan catatan wajib ditegakkan juga di server, bukan hanya di UI.
 *
 * `versi` (opsional, dari kartu) diteruskan apa adanya setelah divalidasi bentuknya;
 * Cairn yang membandingkan (409 `versi_basi` / `digantikan` / `bukan_waiting`). Tanpa
 * `versi` (kartu dari Cairn lama) field tidak dikirim. Konflik TIDAK pernah dicoba ulang.
 */
export async function decideApproval(
  client: CairnClient,
  id: string,
  body: unknown,
  idempotencyKey: string,
  actor: string
): Promise<Result<DecisionResult>> {
  const input = parseDecisionBody(body);
  if (!input.ok) return input;
  const { keputusan, catatan, versi } = input.data;
  const path = `/ledger/approvals/${encodeURIComponent(id)}`;

  const current = await client.get<CairnApproval>(path);
  if (!current.ok) return current;
  const a = current.data;
  if (a.status !== "waiting") {
    if (sameDecision(a, keputusan, catatan, actor)) return { ok: true, data: { approval: a, replayed: true } };
    return notWaiting(id, a);
  }
  if (noteRequired(a.jenis, keputusan) && !catatan) {
    return {
      ok: false,
      error: { kind: "validation", pesan: keputusan === "tolak" ? "catatan wajib untuk Tolak" : "catatan wajib untuk waiver (tunda)" },
    };
  }

  const res = await client.post<CairnApproval>(
    `${path}/decide`,
    { keputusan, ...(catatan ? { catatan } : {}), ...(versi ? { versi } : {}) },
    { idempotencyKey }
  );
  if (res.ok) return { ok: true, data: { approval: res.data, replayed: false } };
  if (res.error.aturan === "versi_wajib") {
    // JS lama ter-cache tidak mengirim `versi`: beri petunjuk muat ulang, bukan galat biasa.
    return { ok: false, error: { ...res.error, pesan: PESAN_VERSI_WAJIB } };
  }
  if (res.error.kind === "conflict") {
    const again = await client.get<CairnApproval>(path);
    if (again.ok) {
      if (sameDecision(again.data, keputusan, catatan, actor)) {
        return { ok: true, data: { approval: again.data, replayed: true } };
      }
      if (again.data.status !== "waiting") {
        return notWaiting(id, again.data);
      }
    }
  }
  return res;
}
