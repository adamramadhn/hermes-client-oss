import { kutip, kutipPath, tampil, tampilParagraf } from "@/lib/ledger/escape";
import type { CairnTask, JenisApproval, PeranPembuat } from "@/lib/ledger/types";

/**
 * Validasi KETAT + model tampilan kunci terstruktur kartu Seneschal (milestone
 * ML; seneschal docs/kartu-approval.md "Kunci terstruktur Seneschal",
 * packages/orchestrator/src/kartu/kartu.ts `kartuSpec`/`kartuKontrak`/
 * `kartuSensitif`).
 *
 * Kartu "terstruktur" = dibuat token `system` ATAU memuat salah satu kunci
 * terstruktur. Kartu seperti itu harus persis berbentuk keluaran daemon untuk
 * jenisnya; selain itu → `tak-dikenal` (UI menyembunyikan tombol Setuju).
 * Kunci yang tidak dikenal juga → `tak-dikenal` (gagal-tertutup: kunci baru
 * daemon butuh pembaruan render ini). Kartu lain (owner/agent, tanpa kunci
 * terstruktur) tetap diurai toleran seperti sebelumnya (`umum`).
 *
 * Semua teks hasil sudah di-escape (escape.ts) dan HANYA untuk dirender sebagai
 * teks. Tautan hanya `tautanDiff`, yang wajib sama persis dengan URL compare
 * yang disusun dari `basis_sha`/`head_sha` tervalidasi.
 */

export const RE_SHA = /^[0-9a-f]{40}$/;
export const RE_TASK = /^T-[1-9][0-9]{0,8}$/;
const RE_MODE = /^[0-7]{6}$/;
const RE_ANEH = /^[A-Z][A-Z0-9_]{0,39}$/;
const RE_TAUTAN = /^https:\/\/github\.com\/([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9._-]{1,100})\/compare\/([0-9a-f]{40})\.\.\.([0-9a-f]{40})$/;

/** Batas daemon (kartu.ts) dan Cairn (snapshot). */
const MAKS_KRITERIA = 50;
const MAKS_ANAK = 100;
const MAKS_BERKAS_SENSITIF = 300;
const MAKS_POLA = 1000;
/** Teks daemon sesudah escape bisa ≤ 10× panjang mentah; batas longgar, tetap terbatas. */
const MAKS_TEKS_TAMPIL = 64 * 1024;

const KUNCI_UMUM = ["keputusan", "konteks", "opsi", "dampak", "digest", "pending_terkait"] as const;
const KUNCI_JENIS: Record<"spec" | "kontrak" | "sensitif", readonly string[]> = {
  spec: ["kriteria", "rencana", "bukti_rencana"],
  kontrak: ["cakupan", "anak"],
  sensitif: ["pr", "head_sha", "basis_sha", "berkas_sensitif", "rincian_sensitif", "diffstat", "tautan_diff", "review", "ci"],
};
export const KUNCI_TERSTRUKTUR: ReadonlySet<string> = new Set(Object.values(KUNCI_JENIS).flat());

// ── Model tampilan ──────────────────────────────────────────────────────────

export interface CakupanTampil {
  /** Glob, dikutip (`kutipPath`). */
  berkas: string[];
  maksBaris: number;
  /** `maks_baris` tidak diisi → bawaan daemon 400. */
  bawaan: boolean;
}

export type StatusWarisan = "mewarisi" | "merged" | "dicabut" | "tak-ditemukan" | "induk-beda";

export interface AnakTampil {
  task: string;
  /** Judul dikutip (`kutip`). */
  judul: string;
  cakupan: CakupanTampil;
  warisan: StatusWarisan;
}

export interface RencanaTampil {
  judul: string;
  ringkasan: string;
  sensitif: boolean;
  anak: { task: string; judul: string; kriteria: string[]; sensitif: boolean }[];
  bukti: { sesi: string; hashBrief: string; hashSkema: string; basis: string };
}

export interface BerkasSensitifTampil {
  /** Path dikutip (`kutipPath`). */
  path: string;
  status: "A" | "D" | "M" | "T";
  modeLama: string;
  modeBaru: string;
  tambah: number;
  hapus: number;
  aneh: string[];
}

export type StrukturKartu =
  | { kind: "umum" }
  | { kind: "spec"; kriteria: string[]; rencana: RencanaTampil | null }
  | {
      kind: "kontrak";
      cakupan: CakupanTampil;
      /** Dari kolom snapshot Cairn `approval.anak` (otoritatif), bukan dari kartu. */
      anak: AnakTampil[];
      /** `null` = approval lama tanpa kolom snapshot (= tanpa anggota). */
      snapshot: "ada" | "tanpa-snapshot";
    }
  | {
      kind: "sensitif";
      pr: number;
      headSha: string;
      basisSha: string;
      berkas: BerkasSensitifTampil[];
      diffstat: string;
      tautanDiff: string;
      review: { sesi: string; hashBrief: string; sha: string };
      ci: { nama: string; run: number; attempt: number; job: number }[];
    }
  | { kind: "tak-dikenal"; alasan: string };

// ── Pembantu validasi ───────────────────────────────────────────────────────

class Tolak extends Error {}
const tolak = (alasan: string): never => {
  throw new Tolak(alasan);
};

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => typeof x === "object" && x !== null && !Array.isArray(x);
const own = (o: Obj, k: string) => Object.prototype.hasOwnProperty.call(o, k);

function objek(x: unknown, nama: string, kunci: readonly string[], wajib: readonly string[] = kunci): Obj {
  if (!isObj(x)) return tolak(`${nama} bukan objek`);
  for (const k of Object.keys(x)) if (!kunci.includes(k)) tolak(`kunci tak dikenal di ${nama}: ${tampil(k).slice(0, 40)}`);
  for (const k of wajib) if (!own(x, k)) tolak(`${nama}.${k} wajib`);
  return x;
}

/**
 * Teks 1..maks CODE POINT, sama dengan `teks` daemon (kartu.ts, review #68 B4): `x.length <= 2 * maks`
 * dulu (murah, membatasi kerja `Array.from`), lalu jumlah code point. Bukan unit UTF-16: kriteria 600
 * emoji (1200 unit) sah di daemon, jadi sah juga di sini.
 */
function teks(x: unknown, nama: string, maks: number): string {
  if (typeof x !== "string" || x.trim().length === 0 || x.length > 2 * maks || Array.from(x).length > maks) {
    return tolak(`${nama} bukan teks sah`);
  }
  return x;
}

function bulat(x: unknown, nama: string, min: number, maks = Number.MAX_SAFE_INTEGER): number {
  if (!Number.isSafeInteger(x) || (x as number) < min || (x as number) > maks) return tolak(`${nama} bukan bilangan bulat sah`);
  return x as number;
}

function daftar(x: unknown, nama: string, min: number, maks: number): unknown[] {
  if (!Array.isArray(x) || x.length < min || x.length > maks) return tolak(`${nama} bukan daftar sah`);
  return x;
}

function cocok(x: unknown, re: RegExp, nama: string): string {
  if (typeof x !== "string" || !re.test(x)) return tolak(`${nama} tidak sah`);
  return x;
}

function bool(x: unknown, nama: string): boolean {
  if (typeof x !== "boolean") return tolak(`${nama} bukan boolean`);
  return x;
}

/** Glob gerbang (seneschal gerbang/glob.ts `polaSah`). */
const RE_POLA = /^[^\p{Cc}\p{Cf}[\]{}\\]+$/u;
export function polaSah(p: unknown): p is string {
  if (typeof p !== "string" || p.length === 0 || p.length > 512 || !RE_POLA.test(p)) return false;
  return p.split("/").every((s) => s !== "" && s !== "." && s !== ".." && (s === "**" || !s.includes("**")));
}

function cakupan(x: unknown, nama: string): CakupanTampil {
  const o = objek(x, nama, ["berkas", "maks_baris"], ["berkas"]);
  const berkas = daftar(o.berkas, `${nama}.berkas`, 1, MAKS_POLA);
  if (!berkas.every(polaSah)) tolak(`${nama}.berkas memuat glob tidak sah`);
  const bawaan = o.maks_baris === undefined;
  const maksBaris = bawaan ? 400 : bulat(o.maks_baris, `${nama}.maks_baris`, 1, 100_000);
  return { berkas: (berkas as string[]).map(kutipPath), maksBaris, bawaan };
}

// ── Kunci umum (mode ketat) ────────────────────────────────────────────────

function cekUmumKetat(k: Obj): void {
  teks(k.keputusan, "keputusan", MAKS_TEKS_TAMPIL);
  teks(k.konteks, "konteks", MAKS_TEKS_TAMPIL);
  if (own(k, "opsi")) {
    const opsi = daftar(k.opsi, "opsi", 1, 10);
    opsi.forEach((o, i) => teks(o, `opsi[${i}]`, MAKS_TEKS_TAMPIL));
  }
  if (own(k, "dampak")) teks(k.dampak, "dampak", MAKS_TEKS_TAMPIL);
  if (own(k, "digest")) teks(k.digest, "digest", MAKS_TEKS_TAMPIL);
  if (own(k, "pending_terkait")) daftar(k.pending_terkait, "pending_terkait", 0, 100).forEach((p) => teks(p, "pending_terkait", 32));
}

// ── Per jenis ───────────────────────────────────────────────────────────────

function spec(k: Obj): StrukturKartu {
  const kriteria = daftar(k.kriteria, "kriteria", 1, MAKS_KRITERIA).map((x, i) => tampil(teks(x, `kriteria[${i}]`, 1000)));
  const adaR = own(k, "rencana");
  if (adaR !== own(k, "bukti_rencana")) tolak("rencana dan bukti_rencana harus ada bersama");
  if (!adaR) return { kind: "spec", kriteria, rencana: null };
  const r = objek(k.rencana, "rencana", ["judul", "ringkasan", "sensitif", "anak"]);
  const b = objek(k.bukti_rencana, "bukti_rencana", ["hash_brief", "hash_skema", "basis", "sesi"]);
  const anak = daftar(r.anak, "rencana.anak", 0, MAKS_ANAK).map((x, i) => {
    const a = objek(x, `rencana.anak[${i}]`, ["task", "judul", "kriteria", "sensitif"]);
    return {
      task: cocok(a.task, RE_TASK, `rencana.anak[${i}].task`),
      judul: kutip(teks(a.judul, `rencana.anak[${i}].judul`, 200)),
      kriteria: daftar(a.kriteria, `rencana.anak[${i}].kriteria`, 1, MAKS_KRITERIA).map((y, j) =>
        tampil(teks(y, `rencana.anak[${i}].kriteria[${j}]`, 1000))
      ),
      sensitif: bool(a.sensitif, `rencana.anak[${i}].sensitif`),
    };
  });
  if (new Set(anak.map((a) => a.task)).size !== anak.length) tolak("rencana.anak memuat task ganda");
  return {
    kind: "spec",
    kriteria,
    rencana: {
      judul: kutip(teks(r.judul, "rencana.judul", 200)),
      ringkasan: tampil(teks(r.ringkasan, "rencana.ringkasan", 4000)),
      sensitif: bool(r.sensitif, "rencana.sensitif"),
      anak,
      bukti: {
        sesi: tampil(teks(b.sesi, "bukti_rencana.sesi", 256)),
        hashBrief: tampil(teks(b.hash_brief, "bukti_rencana.hash_brief", 256)),
        hashSkema: tampil(teks(b.hash_skema, "bukti_rencana.hash_skema", 256)),
        basis: cocok(b.basis, RE_SHA, "bukti_rencana.basis"),
      },
    },
  };
}

export interface KonteksKontrak {
  /** Task approval (induk). */
  task: string | null;
  /** Kolom `approval.anak` dari Cairn: undefined/null = tidak ada snapshot. */
  snapshot: unknown;
  tasks: ReadonlyMap<string, CairnTask>;
}

function statusWarisan(id: string, induk: string | null, tasks: ReadonlyMap<string, CairnTask>): StatusWarisan {
  const t = tasks.get(id);
  if (!t) return "tak-ditemukan";
  if (typeof t.induk === "string" && induk !== null && t.induk !== induk) return "induk-beda";
  if (t.warisan_dicabut === true) return "dicabut";
  if (t.status === "merged") return "merged";
  return "mewarisi";
}

function kontrak(k: Obj, ctx: KonteksKontrak): StrukturKartu {
  const cak = cakupan(k.cakupan, "cakupan");
  const harapan = own(k, "anak")
    ? daftar(k.anak, "anak", 1, MAKS_ANAK).map((x, i) => {
        const a = objek(x, `anak[${i}]`, ["task", "judul", "cakupan"]);
        cakupan(a.cakupan, `anak[${i}].cakupan`);
        teks(a.judul, `anak[${i}].judul`, 200);
        return cocok(a.task, RE_TASK, `anak[${i}].task`);
      })
    : [];
  if (new Set(harapan).size !== harapan.length) tolak("anak memuat task ganda");

  if (ctx.snapshot === null || ctx.snapshot === undefined) {
    // Approval kontrak lama (sebelum MC1): tanpa snapshot = tanpa anggota. Kartu yang
    // mengharapkan anak tetapi tanpa snapshot tidak boleh disetujui: pemilik tak melihat pewaris.
    if (harapan.length > 0) tolak("kartu menyebut anak, tetapi snapshot anak Cairn tidak ada");
    return { kind: "kontrak", cakupan: cak, anak: [], snapshot: "tanpa-snapshot" };
  }
  const snap = daftar(ctx.snapshot, "snapshot anak", 0, MAKS_ANAK).map((x, i) => {
    const a = objek(x, `snapshot[${i}]`, ["task", "judul", "cakupan"]);
    const task = cocok(a.task, RE_TASK, `snapshot[${i}].task`);
    return {
      task,
      judul: kutip(teks(a.judul, `snapshot[${i}].judul`, 1000)),
      cakupan: cakupan(a.cakupan, `snapshot[${i}].cakupan`),
      warisan: statusWarisan(task, ctx.task, ctx.tasks),
    };
  });
  const himpunan = new Set(snap.map((a) => a.task));
  if (himpunan.size !== snap.length) tolak("snapshot anak memuat task ganda");
  if (own(k, "anak") && (harapan.length !== himpunan.size || !harapan.every((t) => himpunan.has(t)))) {
    tolak("anak di kartu tidak sama dengan snapshot Cairn");
  }
  return { kind: "kontrak", cakupan: cak, anak: snap, snapshot: "ada" };
}

function sensitif(k: Obj): StrukturKartu {
  const pr = bulat(k.pr, "pr", 1);
  const headSha = cocok(k.head_sha, RE_SHA, "head_sha");
  const basisSha = cocok(k.basis_sha, RE_SHA, "basis_sha");
  const daftarBerkas = daftar(k.berkas_sensitif, "berkas_sensitif", 1, MAKS_BERKAS_SENSITIF).map((p, i) =>
    teks(p, `berkas_sensitif[${i}]`, 4096)
  );
  const himpunan = new Set(daftarBerkas);
  if (himpunan.size !== daftarBerkas.length) tolak("berkas_sensitif memuat path ganda");
  const rincian = new Map<string, BerkasSensitifTampil>();
  daftar(k.rincian_sensitif, "rincian_sensitif", 1, MAKS_BERKAS_SENSITIF).forEach((x, i) => {
    const n = `rincian_sensitif[${i}]`;
    const r = objek(x, n, ["path", "status", "mode_lama", "mode_baru", "tambah", "hapus", "aneh"]);
    const path = teks(r.path, `${n}.path`, 4096);
    if (!himpunan.has(path) || rincian.has(path)) tolak(`${n}.path tidak cocok dengan berkas_sensitif`);
    const status = r.status;
    if (status !== "A" && status !== "D" && status !== "M" && status !== "T") tolak(`${n}.status tidak sah`);
    rincian.set(path, {
      path: kutipPath(path),
      status: status as BerkasSensitifTampil["status"],
      modeLama: cocok(r.mode_lama, RE_MODE, `${n}.mode_lama`),
      modeBaru: cocok(r.mode_baru, RE_MODE, `${n}.mode_baru`),
      tambah: bulat(r.tambah, `${n}.tambah`, 0),
      hapus: bulat(r.hapus, `${n}.hapus`, 0),
      aneh: daftar(r.aneh, `${n}.aneh`, 0, 20).map((a, j) => cocok(a, RE_ANEH, `${n}.aneh[${j}]`)),
    });
  });
  if (rincian.size !== himpunan.size) tolak("rincian_sensitif tidak mencakup semua berkas_sensitif");

  const tautan = cocok(k.tautan_diff, RE_TAUTAN, "tautan_diff");
  const m = RE_TAUTAN.exec(tautan) as RegExpExecArray;
  if (m[2] === "." || m[2] === ".." || m[3] !== basisSha || m[4] !== headSha) tolak("tautan_diff tidak cocok dengan basis_sha/head_sha");

  const rv = objek(k.review, "review", ["sesi", "hash_brief", "sha"]);
  if (rv.sha !== headSha) tolak("review.sha tidak sama dengan head_sha");
  const ci = daftar(k.ci, "ci", 1, 50).map((x, i) => {
    const c = objek(x, `ci[${i}]`, ["nama", "run", "attempt", "job"]);
    return {
      nama: tampil(teks(c.nama, `ci[${i}].nama`, 200)),
      run: bulat(c.run, `ci[${i}].run`, 1),
      attempt: bulat(c.attempt, `ci[${i}].attempt`, 1),
      job: bulat(c.job, `ci[${i}].job`, 1),
    };
  });
  return {
    kind: "sensitif",
    pr,
    headSha,
    basisSha,
    berkas: daftarBerkas.map((p) => rincian.get(p) as BerkasSensitifTampil),
    diffstat: tampilParagraf(teks(k.diffstat, "diffstat", 256 * 1024)),
    tautanDiff: tautan,
    review: {
      sesi: tampil(teks(rv.sesi, "review.sesi", 256)),
      hashBrief: tampil(teks(rv.hash_brief, "review.hash_brief", 256)),
      sha: headSha,
    },
    ci,
  };
}

/** Kartu ini wajib divalidasi ketat (dibuat `system` atau memuat kunci terstruktur)? */
export function perluKetat(kartu: unknown, peran: PeranPembuat | undefined): boolean {
  if (peran === "system") return true;
  return isObj(kartu) && Object.keys(kartu).some((key) => KUNCI_TERSTRUKTUR.has(key));
}

/**
 * Struktur kartu. Tidak pernah melempar: bentuk apa pun yang tidak sah →
 * `{ kind: "tak-dikenal", alasan }`.
 */
export function strukturKartu(
  jenis: JenisApproval,
  kartu: unknown,
  peran: PeranPembuat | undefined,
  ctx: KonteksKontrak
): StrukturKartu {
  try {
    if (jenis === "kontrak" && ctx.snapshot !== null && ctx.snapshot !== undefined && !Array.isArray(ctx.snapshot)) {
      tolak("snapshot anak Cairn bukan daftar");
    }
    if (jenis !== "kontrak" && ctx.snapshot !== null && ctx.snapshot !== undefined) tolak("snapshot anak pada approval bukan kontrak");
    if (!perluKetat(kartu, peran)) {
      // Kartu kontrak bebas (owner/agent) yang punya snapshot anak: snapshot tetap wajib tampil.
      if (jenis === "kontrak" && Array.isArray(ctx.snapshot) && ctx.snapshot.length > 0) {
        tolak("approval kontrak dengan snapshot anak tetapi tanpa cakupan terstruktur");
      }
      return { kind: "umum" };
    }
    if (jenis === "tunda") return tolak("kartu waiver (tunda) tidak dibuat daemon");
    const k = objek(kartu, "kartu", [...KUNCI_UMUM, ...KUNCI_JENIS[jenis]], []);
    cekUmumKetat(k);
    if (jenis === "spec") return spec(k);
    if (jenis === "kontrak") return kontrak(k, ctx);
    return sensitif(k);
  } catch (e) {
    return { kind: "tak-dikenal", alasan: e instanceof Tolak ? e.message : "bentuk kartu tak dikenal" };
  }
}
