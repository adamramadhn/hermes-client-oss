import type {
  CairnPending,
  CairnProject,
  CairnQueueItem,
  CairnTask,
  LedgerOverview,
  Section,
  StatusQueue,
  StatusTask,
} from "@/lib/ledger/types";

// ── Entri rusak dari Cairn ──────────────────────────────────────────────────

const obj = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
const berId = (kunci: string) => (x: unknown) => obj(x) && typeof x[kunci] === "string";

/**
 * Buang entri yang bukan objek ber-ID string (mis. `null`) dari daftar Cairn agar
 * `new Map(...)`, pengurutan, dan render tidak crash. Approval TIDAK disaring di sini:
 * entri rusak tetap tampil sebagai "kartu tidak dikenal" (card.ts).
 */
export function rapikanOverview(data: LedgerOverview): LedgerOverview {
  const daftar = <T>(xs: unknown, kunci: string): T[] => (Array.isArray(xs) ? (xs.filter(berId(kunci)) as T[]) : []);
  const seksi = <T>(sec: Section<T[]>, kunci: string): Section<T[]> => (sec.ok ? { ok: true, data: daftar<T>(sec.data, kunci) } : sec);
  return {
    ...data,
    projects: daftar<CairnProject>(data.projects, "id"),
    tasks: daftar<CairnTask>(data.tasks, "id"),
    approvals: Array.isArray(data.approvals) ? data.approvals : [],
    pending: seksi<CairnPending>(data.pending, "id"),
    queue: seksi<CairnQueueItem>(data.queue, "task"),
  };
}

const num = (id: string) => Number(id.slice(id.lastIndexOf("-") + 1)) || 0;
const byId = <T extends { id: string }>(a: T, b: T) => num(a.id) - num(b.id);

// ── Pending per proyek ──────────────────────────────────────────────────────

export type BlockingMark =
  | { kind: "rilis"; waived: boolean }
  | {
      kind: "task";
      task: string;
      taskJudul: string | null;
      waivedTask: boolean;
      waivedRilis: boolean;
      /** Task target berstatus `dibatalkan`: pending tak lagi menahan review maupun rilis (Cairn skema 4). */
      taskDibatalkan: boolean;
    }
  | { kind: "none" }
  | { kind: "unknown"; raw: string };

export interface PendingRow {
  pending: CairnPending;
  mark: BlockingMark;
  /** Pending ini menahan gerbang rilis (rilis atau task:* tanpa waiver rilis). */
  holdsRelease: boolean;
}

export interface PendingGroup {
  project: string;
  nama: string;
  rows: PendingRow[];
}

export function blockingMark(p: CairnPending, tasks: ReadonlyMap<string, CairnTask>): BlockingMark {
  const waivedRilis = p.waivers.includes("rilis");
  if (p.blocking_for === "rilis") return { kind: "rilis", waived: waivedRilis };
  if (p.blocking_for === "none") return { kind: "none" };
  const m = /^task:(T-\d+)$/.exec(p.blocking_for);
  if (m) {
    return {
      kind: "task",
      task: m[1],
      taskJudul: tasks.get(m[1])?.judul ?? null,
      waivedTask: p.waivers.includes("task"),
      waivedRilis,
      taskDibatalkan: tasks.get(m[1])?.status === "dibatalkan",
    };
  }
  return { kind: "unknown", raw: p.blocking_for };
}

export function groupPending(
  pending: readonly CairnPending[],
  projects: readonly CairnProject[],
  tasks: readonly CairnTask[]
): PendingGroup[] {
  const taskMap = new Map(tasks.map((t) => [t.id, t]));
  const names = new Map(projects.map((p) => [p.id, p.nama]));
  const groups = new Map<string, PendingRow[]>();
  for (const p of [...pending].filter((x) => x.status === "open").sort(byId)) {
    const mark = blockingMark(p, taskMap);
    const holdsRelease =
      (mark.kind === "rilis" && !mark.waived) || (mark.kind === "task" && !mark.waivedRilis && !mark.taskDibatalkan);
    const rows = groups.get(p.project) ?? [];
    rows.push({ pending: p, mark, holdsRelease });
    groups.set(p.project, rows);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => num(a) - num(b))
    .map(([project, rows]) => ({ project, nama: names.get(project) ?? project, rows }));
}

// ── Antrean PR ──────────────────────────────────────────────────────────────

export interface ChainLink {
  task: string;
  judul: string | null;
  /** Status antrean bila task ada di antrean, selain itu status task. */
  status: StatusQueue | StatusTask | "tidak dikenal";
  inQueue: boolean;
}

export interface QueueRow {
  item: CairnQueueItem;
  judul: string | null;
  /** Leluhur transitif (yang paling jauh dulu), tanpa item itu sendiri. */
  chain: ChainLink[];
  compareUrl: string | null;
}

const REPO = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/;

/** Tautan compare GitHub hanya bila repo berbentuk owner/nama. */
export function compareUrl(repo: string, base: string, branch: string): string | null {
  const m = REPO.exec(repo);
  if (!m || [m[1], m[2]].some((s) => s === "." || s === "..")) return null;
  if (!base || !branch) return null;
  const ref = (s: string) => s.split("/").map(encodeURIComponent).join("/");
  return `https://github.com/${m[1]}/${m[2]}/compare/${ref(base)}...${ref(branch)}`;
}

/** Item aktif (bukan merged) urut antrean, masing-masing dengan rantai dependensinya. */
export function queueRows(queue: readonly CairnQueueItem[], tasks: readonly CairnTask[]): QueueRow[] {
  const taskMap = new Map(tasks.map((t) => [t.id, t]));
  const queueMap = new Map(queue.map((q) => [q.task, q]));
  const deps = (id: string) => queueMap.get(id)?.depends_on ?? taskMap.get(id)?.depends_on ?? [];

  const chainOf = (start: string): ChainLink[] => {
    // BFS dengan kedalaman; leluhur terjauh ditampilkan lebih dulu.
    const depth = new Map<string, number>();
    const todo: [string, number][] = deps(start).map((d) => [d, 1]);
    while (todo.length) {
      const [id, d] = todo.shift() as [string, number];
      if (id === start || (depth.get(id) ?? 0) >= d) continue;
      depth.set(id, d);
      if (d < 50) for (const n of deps(id)) todo.push([n, d + 1]);
    }
    return [...depth.entries()]
      .sort(([a, da], [b, db]) => db - da || num(a) - num(b))
      .map(([id]) => {
        const q = queueMap.get(id);
        const t = taskMap.get(id);
        return {
          task: id,
          judul: t?.judul ?? null,
          status: q?.status ?? t?.status ?? "tidak dikenal",
          inQueue: !!q,
        };
      });
  };

  return [...queue]
    .filter((q) => q.status !== "merged")
    .sort((a, b) => a.urutan - b.urutan)
    .map((item) => ({
      item,
      judul: taskMap.get(item.task)?.judul ?? null,
      chain: chainOf(item.task),
      compareUrl: compareUrl(item.repo, item.base, item.branch),
    }));
}

export const QUEUE_STATUS_LABEL: Record<StatusQueue, string> = {
  waiting: "Menunggu dependensi",
  ready: "Siap",
  ci: "CI berjalan",
  merged: "Merged",
  halted: "Terhenti",
};

// ── Task (aktif vs dibatalkan) ──────────────────────────────────────────────

export interface TaskRow {
  task: CairnTask;
  /** Nama proyek (atau ID bila tak dikenal). */
  proyek: string;
}

export interface TaskGroups {
  /** Task belum berstatus akhir, urut nomor ID. Status tak dikenal ikut di sini (tanpa tombol tutup). */
  aktif: TaskRow[];
  /** Task `dibatalkan` (Cairn skema 4), terbaru dulu (waktu pembatalan, lalu nomor ID). */
  dibatalkan: TaskRow[];
}

/** Memisahkan task aktif dari yang dibatalkan; task merged tidak ditampilkan di sini. */
export function taskGroups(tasks: readonly CairnTask[], projects: readonly CairnProject[]): TaskGroups {
  const names = new Map(projects.map((p) => [p.id, p.nama]));
  const row = (task: CairnTask): TaskRow => ({ task, proyek: names.get(task.project) ?? task.project });
  const waktu = (t: CairnTask) => {
    const ms = typeof t.diperbarui === "string" ? Date.parse(t.diperbarui) : NaN;
    return Number.isFinite(ms) ? ms : 0;
  };
  return {
    aktif: tasks
      .filter((t) => t.status !== "merged" && t.status !== "dibatalkan")
      .sort(byId)
      .map(row),
    dibatalkan: tasks
      .filter((t) => t.status === "dibatalkan")
      .sort((a, b) => waktu(b) - waktu(a) || byId(b, a))
      .map(row),
  };
}

export const TASK_STATUS_LABEL: Record<StatusTask, string> = {
  spec: "Spec",
  desain: "Desain",
  kontrak: "Kontrak",
  build: "Build",
  review: "Review",
  merged: "Merged",
  blocked: "Blocked",
  dibatalkan: "Dibatalkan",
};
