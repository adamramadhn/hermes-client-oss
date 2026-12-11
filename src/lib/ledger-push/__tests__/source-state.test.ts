import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { parseQuietHours, watchConfigFromEnv } from "@/lib/ledger-push/config";
import { reconcile } from "@/lib/ledger-push/plan";
import { fetchWaiting, toWaiting, watchClient, type WaitingApproval } from "@/lib/ledger-push/source";
import { createStateStore, defaultStateFile, parseState, type PushState } from "@/lib/ledger-push/state";

const WATCH = "tok-agent-RAHASIA-0123456789abcdef0123456789abcdef";
const OWNER = "tok-owner-RAHASIA-0123456789abcdef0123456789abcdef";
const env = (o: Record<string, string | undefined>) => o as unknown as NodeJS.ProcessEnv;
const ENV = env({ CAIRN_URL: "http://127.0.0.1:7421", CAIRN_TOKEN_WATCH: WATCH });
const T0 = new Date("2026-12-05T01:00:00.000Z");

// ── config ──────────────────────────────────────────────────────────────────
describe("watchConfigFromEnv", () => {
  it("nilai bawaan: poll 30 dtk, pengingat 4 jam × 3, senyap 22:00-07:00 WIB, 6 push / 15 mnt, ringkasan > 3", () => {
    const r = watchConfigFromEnv(ENV);
    expect(r).toEqual({
      ok: true,
      config: {
        url: "http://127.0.0.1:7421",
        token: WATCH,
        pollMs: 30_000,
        reminderEveryMs: 4 * 3_600_000,
        reminderMax: 3,
        quiet: { startMin: 22 * 60, endMin: 7 * 60 },
        rateMax: 6,
        rateWindowMs: 15 * 60_000,
        batchMax: 3,
      },
    });
  });

  it("tanpa CAIRN_TOKEN_WATCH → nonaktif (token owner TIDAK dipakai sebagai cadangan)", () => {
    const r = watchConfigFromEnv(env({ CAIRN_URL: ENV.CAIRN_URL, CAIRN_TOKEN_OWNER: OWNER }));
    expect(r).toEqual({ ok: false, alasan: "CAIRN_TOKEN_WATCH belum di-set" });
  });

  it.each([
    ["sama persis dengan owner", OWNER, OWNER],
    ["owner dengan newline di file env", OWNER, `${OWNER}\n`],
  ])("token watch %s → nonaktif", (_label, watch, owner) => {
    const r = watchConfigFromEnv({ ...ENV, CAIRN_TOKEN_WATCH: watch, CAIRN_TOKEN_OWNER: owner });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.alasan).toMatch(/sama dengan token owner/);
      expect(r.alasan).not.toContain(OWNER);
    }
  });

  it.each([
    ["pendek", "abc"],
    ["spasi di akhir", `${WATCH} `],
    ["newline", `${WATCH}\n`],
    ["non-ASCII", `${WATCH}é`],
  ])("token watch %s → nonaktif tanpa membocorkan nilainya", (_label, token) => {
    const r = watchConfigFromEnv({ ...ENV, CAIRN_TOKEN_WATCH: token });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.alasan).not.toContain(token.trim());
  });

  it.each([
    [undefined, "CAIRN_URL belum di-set"],
    ["https://cairn.contoh.id", "CAIRN_URL harus"],
    ["http://10.0.0.5:7420", "CAIRN_URL harus"],
    ["http://user:pw@127.0.0.1:7421", "CAIRN_URL harus"],
    ["http://127.0.0.1:7421/?x=1", "CAIRN_URL harus"],
    ["ftp://127.0.0.1:7421", "CAIRN_URL harus"],
    ["bukan url", "CAIRN_URL harus"],
  ])("CAIRN_URL %s → nonaktif", (url, alasan) => {
    const r = watchConfigFromEnv({ ...ENV, CAIRN_URL: url });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.alasan).toContain(alasan);
  });

  it.each(["http://127.0.0.1:7420", "http://localhost:7421", "http://[::1]:7421"])("CAIRN_URL loopback %s diterima", (url) => {
    expect(watchConfigFromEnv({ ...ENV, CAIRN_URL: url }).ok).toBe(true);
  });

  it.each([
    ["CAIRN_PUSH_POLL_SECONDS", "5"],
    ["CAIRN_PUSH_POLL_SECONDS", " 30"],
    ["CAIRN_PUSH_POLL_SECONDS", "1e2"],
    ["CAIRN_PUSH_REMINDER_HOURS", "4.5"],
    ["CAIRN_PUSH_REMINDER_HOURS", "-1"],
    ["CAIRN_PUSH_REMINDER_MAX", "abc"],
    ["CAIRN_PUSH_RATE_MAX", "0"],
    ["CAIRN_PUSH_RATE_WINDOW_MINUTES", "99999"],
    ["CAIRN_PUSH_BATCH_MAX", "0"],
    ["CAIRN_PUSH_QUIET_HOURS", "22-07"],
  ])("%s=%j tidak valid → nonaktif (tanpa bawaan diam-diam)", (name, value) => {
    const r = watchConfigFromEnv({ ...ENV, [name]: value });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.alasan).toContain(name);
  });

  it("pengingat bisa dimatikan (0) dan jam senyap bisa off / diatur", () => {
    const r = watchConfigFromEnv({ ...ENV, CAIRN_PUSH_REMINDER_HOURS: "0", CAIRN_PUSH_QUIET_HOURS: "off" });
    expect(r.ok && r.config.reminderEveryMs).toBe(0);
    expect(r.ok && r.config.quiet).toBeNull();
  });

  it("parseQuietHours", () => {
    expect(parseQuietHours("21:30-06:15")).toEqual({ startMin: 21 * 60 + 30, endMin: 6 * 60 + 15 });
    expect(parseQuietHours("13:00-14:00")).toEqual({ startMin: 780, endMin: 840 });
    expect(parseQuietHours("off")).toBeNull();
    expect(parseQuietHours("24:00-07:00")).toMatch(/HH:MM/);
    expect(parseQuietHours("07:00-07:00")).toMatch(/tidak boleh sama/);
    expect(parseQuietHours("OFF")).toMatch(/HH:MM/);
  });
});

// ── sumber ──────────────────────────────────────────────────────────────────
interface Call {
  url: string;
  method: string;
  headers: Headers;
}

function fakeCairn(respond: (call: Call) => Response) {
  const calls: Call[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = { url: String(input), method: init?.method ?? "GET", headers: new Headers(init?.headers) };
    calls.push(call);
    return respond(call);
  }) as typeof fetch;
  return { calls, client: watchClient({ url: "http://127.0.0.1:7421", token: WATCH }, fetchImpl) };
}

const RAHASIA_KARTU = "Kontrak klien PT Rahasia senilai 2M";
const row = (over: Record<string, unknown> = {}) => ({
  id: "APR-1",
  project: "PRJ-1",
  task: "T-1",
  jenis: "sensitif",
  kartu: { keputusan: RAHASIA_KARTU, konteks: RAHASIA_KARTU },
  status: "waiting",
  keputusan: null,
  catatan: "catatan rahasia",
  pending: null,
  gerbang: null,
  dibuat: "2026-12-05T00:00:00.000Z",
  ...over,
});

describe("fetchWaiting", () => {
  it("GET /ledger/approvals?status=waiting dengan token watch + actor pemantau; hanya id/project/dibuat yang keluar", async () => {
    const { calls, client } = fakeCairn(() => Response.json([row(), row({ id: "APR-2", project: "PRJ-2" })]));
    const r = await fetchWaiting(client);
    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe("GET");
    expect(calls[0].url).toBe("http://127.0.0.1:7421/ledger/approvals?status=waiting");
    expect(calls[0].headers.get("authorization")).toBe(`Bearer ${WATCH}`);
    expect(calls[0].headers.get("x-cairn-actor")).toBe("hermes-client-push");
    expect(r).toEqual({
      ok: true,
      dibuang: 0,
      approvals: [
        { id: "APR-1", project: "PRJ-1", dibuat: "2026-12-05T00:00:00.000Z" },
        { id: "APR-2", project: "PRJ-2", dibuat: "2026-12-05T00:00:00.000Z" },
      ],
    });
    const text = JSON.stringify(r);
    for (const bocor of [RAHASIA_KARTU, "catatan rahasia", "sensitif", "T-1", WATCH]) expect(text).not.toContain(bocor);
  });

  it("baris tak terduga dibuang dan dihitung, ID ganda hanya sekali", async () => {
    const { client } = fakeCairn(() =>
      Response.json([
        row(),
        row(), // ganda
        row({ id: "APR-3", status: "decided" }),
        row({ id: "APR-4", status: "dibatalkan" }),
        row({ id: "apr-5" }),
        row({ id: "APR-6", project: "Klien Rahasia" }),
        row({ id: "APR-7", dibuat: "kemarin" }),
        row({ id: "APR-8\n" }),
        null,
        "APR-9",
        row({ id: "APR-10", project: "PRJ-3" }),
      ])
    );
    const r = await fetchWaiting(client);
    expect(r.ok && r.approvals.map((a) => a.id)).toEqual(["APR-1", "APR-10"]);
    expect(r.ok && r.dibuang).toBe(9);
  });

  it("respons bukan array → error (state tidak boleh disentuh)", async () => {
    const { client } = fakeCairn(() => Response.json({ approvals: [] }));
    expect(await fetchWaiting(client)).toEqual({ ok: false, error: { kind: "upstream", pesan: "respons approval Cairn bukan array" } });
  });

  it("401 → pesan menyebut CAIRN_TOKEN_WATCH dan peran agent, bukan owner; token tidak bocor", async () => {
    const { client } = fakeCairn(() => Response.json({ error: { kode: "TIDAK_TEROTENTIKASI", pesan: `token ${WATCH} salah` } }, { status: 401 }));
    const r = await fetchWaiting(client);
    expect(r).toEqual({ ok: false, error: { kind: "auth", pesan: "Cairn menolak token agent (401). Periksa CAIRN_TOKEN_WATCH di server." } });
  });

  it("Cairn mati → unreachable, tanpa token di pesan", async () => {
    const client = watchClient({ url: "http://127.0.0.1:7421", token: WATCH }, (async () => {
      throw new TypeError(`fetch failed ${WATCH}`);
    }) as typeof fetch);
    const r = await fetchWaiting(client);
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).not.toContain(WATCH);
  });

  it("toWaiting menolak objek tanpa status waiting", () => {
    expect(toWaiting(row({ status: undefined }))).toBeNull();
    expect(toWaiting(row())).toEqual({ id: "APR-1", project: "PRJ-1", dibuat: "2026-12-05T00:00:00.000Z" });
  });
});

// ── rekonsiliasi ────────────────────────────────────────────────────────────
const w = (id: string, project = "PRJ-1", dibuat = "2026-12-05T00:00:00.000Z"): WaitingApproval => ({ id, project, dibuat });

describe("reconcile", () => {
  it("jalan pertama (state null): semua yang menunggu baru dan ditandai awal", () => {
    const r = reconcile(null, [w("APR-1"), w("APR-2", "PRJ-2")], T0);
    expect(r.baru).toEqual(["APR-1", "APR-2"]);
    expect(r.selesai).toEqual([]);
    expect(r.state.approvals["APR-1"]).toEqual({
      project: "PRJ-1",
      dibuat: "2026-12-05T00:00:00.000Z",
      ditemukan: T0.toISOString(),
      awal: true,
      status: "antre",
      tag: null,
      percobaan: 0,
      cobaLagi: null,
      terkirim: null,
      pengingat: 0,
      pengingatTerakhir: null,
    });
  });

  it("approval yang sudah dikenal tidak dianggap baru dan statusnya dipertahankan", () => {
    const first = reconcile(null, [w("APR-1")], T0).state;
    first.approvals["APR-1"] = { ...first.approvals["APR-1"], status: "terkirim", terkirim: T0.toISOString(), pengingat: 2 };
    const r = reconcile(first, [w("APR-1"), w("APR-3")], new Date(T0.getTime() + 30_000));
    expect(r.baru).toEqual(["APR-3"]);
    expect(r.state.approvals["APR-1"].status).toBe("terkirim");
    expect(r.state.approvals["APR-1"].pengingat).toBe(2);
    expect(r.state.approvals["APR-3"].awal).toBe(false);
  });

  it("approval yang hilang dari daftar waiting (diputuskan/dibatalkan) dihapus → pengingatnya berhenti", () => {
    const s = reconcile(null, [w("APR-1"), w("APR-2")], T0).state;
    const r = reconcile(s, [w("APR-2")], T0);
    expect(r.selesai).toEqual(["APR-1"]);
    expect(Object.keys(r.state.approvals)).toEqual(["APR-2"]);
    expect(reconcile(r.state, [], T0).state.approvals).toEqual({});
  });

  it("ID dipakai ulang setelah restore (dibuat berbeda) → approval baru, bukan ditekan", () => {
    const s = reconcile(null, [w("APR-1")], T0).state;
    s.approvals["APR-1"].status = "terkirim";
    const r = reconcile(s, [w("APR-1", "PRJ-1", "2026-12-06T00:00:00.000Z")], T0);
    expect(r.baru).toEqual(["APR-1"]);
    expect(r.state.approvals["APR-1"].status).toBe("antre");
    expect(r.state.approvals["APR-1"].awal).toBe(false);
  });

  it("riwayat batas laju ikut dibawa", () => {
    const s: PushState = { versi: 1, approvals: {}, kirim: [T0.toISOString()] };
    expect(reconcile(s, [], T0).state.kirim).toEqual([T0.toISOString()]);
  });
});

// ── state file ──────────────────────────────────────────────────────────────
describe("state store", () => {
  let dir: string;
  let file: string;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "ledger-push-"));
    file = path.join(dir, "vault", "ledger-push-state.json");
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("lokasi bawaan di <HERMES_HOME>/vault", () => {
    expect(defaultStateFile(env({ HERMES_HOME: "/x" }))).toBe("/x/vault/ledger-push-state.json");
  });

  it("file belum ada → state null (jalan pertama)", async () => {
    expect(await createStateStore(file).load()).toEqual({ state: null, rusak: false });
  });

  it("simpan lalu muat: sama persis; file 600, dir 700, tanpa sisa tmp", async () => {
    const store = createStateStore(file);
    const s = reconcile(null, [w("APR-1"), w("APR-2", "PRJ-2")], T0).state;
    await store.save(s);
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect((await stat(path.dirname(file))).mode & 0o777).toBe(0o700);
    expect(await readdir(path.dirname(file))).toEqual(["ledger-push-state.json"]);
    expect(await createStateStore(file).load()).toEqual({ state: s, rusak: false });
  });

  it.each([
    ["bukan JSON", "{rusak"],
    ["versi lain", JSON.stringify({ versi: 2, approvals: {}, kirim: [] })],
    ["ID tak valid", JSON.stringify({ versi: 1, approvals: { "APR-1; rm": {} }, kirim: [] })],
    ["entri kurang field", JSON.stringify({ versi: 1, approvals: { "APR-1": { project: "PRJ-1" } }, kirim: [] })],
    ["kirim bukan array", JSON.stringify({ versi: 1, approvals: {}, kirim: "x" })],
    ["array", "[]"],
  ])("file rusak (%s) → dipindah ke .rusak-*, state null + rusak", async (_label, text) => {
    const store = createStateStore(file);
    await store.save(reconcile(null, [], T0).state);
    await writeFile(file, text, { mode: 0o600 });
    expect(await store.load()).toEqual({ state: null, rusak: true });
    const files = await readdir(path.dirname(file));
    expect(files.some((f) => f.startsWith("ledger-push-state.json.rusak-"))).toBe(true);
    expect(files).not.toContain("ledger-push-state.json");
  });

  it("salinan .rusak-* dibatasi RUSAK_KEEP terbaru; file lain di vault tidak tersentuh", async () => {
    const { RUSAK_KEEP } = await import("@/lib/ledger-push/state");
    const d = path.dirname(file);
    await (await import("node:fs/promises")).mkdir(d, { recursive: true });
    // 7 salinan lama (mtime/ms berurutan) + file lain yang mirip namanya
    for (let i = 1; i <= 7; i++) await writeFile(`${file}.rusak-${1_000 + i}`, "x");
    await writeFile(`${file}.rusak-catatan`, "bukan salinan");
    await writeFile(path.join(d, "pwa-push-subs.json"), "[]");
    await writeFile(file, "{rusak");
    const store = createStateStore(file);
    expect(await store.load()).toEqual({ state: null, rusak: true });
    const left = (await readdir(d)).filter((f) => /\.rusak-\d+$/.test(f)).sort();
    expect(left).toHaveLength(RUSAK_KEEP);
    expect(left).not.toContain("ledger-push-state.json.rusak-1001"); // yang tertua dihapus
    expect(left.some((f) => Number(f.split("rusak-")[1]) > 1_000_000)).toBe(true); // salinan baru (Date.now) tersimpan
    expect(await readdir(d)).toEqual(expect.arrayContaining(["ledger-push-state.json.rusak-catatan", "pwa-push-subs.json"]));
  });

  it("file tidak terbaca (bukan ENOENT) → melempar, bukan dianggap jalan pertama", async () => {
    const store = createStateStore(dir); // direktori, bukan file → EISDIR
    await expect(store.load()).rejects.toThrow();
  });

  it("simpan berurutan: penulisan beruntun tidak saling menimpa sebagian", async () => {
    const store = createStateStore(file);
    const states = Array.from({ length: 20 }, (_, i) => reconcile(null, [w(`APR-${i + 1}`)], T0).state);
    await Promise.all(states.map((s) => store.save(s)));
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual(states[19]);
  });

  it("parseState menyalin (tidak berbagi referensi dengan input)", () => {
    const s = reconcile(null, [w("APR-1")], T0).state;
    const p = parseState(JSON.parse(JSON.stringify(s)))!;
    expect(p).toEqual(s);
  });
});

// ── restart ─────────────────────────────────────────────────────────────────
describe("tahan restart", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "ledger-push-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("siklus → simpan → proses baru memuat → daftar sama: tidak ada yang baru (tanpa push ganda)", async () => {
    const file = path.join(dir, "state.json");
    const a = reconcile(null, [w("APR-1"), w("APR-2")], T0);
    await createStateStore(file).save(a.state);
    const loaded = (await createStateStore(file).load()).state;
    const b = reconcile(loaded, [w("APR-1"), w("APR-2")], new Date(T0.getTime() + 60_000));
    expect(b.baru).toEqual([]);
    expect(b.state.approvals).toEqual(a.state.approvals);
  });

  it("approval dibuat saat proses mati / Cairn tak terjangkau tetap terdeteksi di siklus sukses berikutnya", async () => {
    const file = path.join(dir, "state.json");
    await createStateStore(file).save(reconcile(null, [w("APR-1")], T0).state);
    const loaded = (await createStateStore(file).load()).state;
    const r = reconcile(loaded, [w("APR-1"), w("APR-2"), w("APR-3")], T0);
    expect(r.baru).toEqual(["APR-2", "APR-3"]);
    expect(r.state.approvals["APR-2"].awal).toBe(false);
  });
});

// ── penjaga kebocoran token ─────────────────────────────────────────────────
describe("token watch hanya dibaca di server", () => {
  it("hanya ledger-push/config.ts yang membaca env CAIRN_TOKEN_WATCH; kode client tidak menyebutnya", async () => {
    const { readdirSync, readFileSync, statSync } = await import("node:fs");
    const root = path.join(process.cwd(), "src");
    const files: string[] = [];
    const walk = (d: string) => {
      for (const f of readdirSync(d)) {
        const p = path.join(d, f);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.(ts|tsx)$/.test(f) && !p.includes("__tests__")) files.push(p);
      }
    };
    walk(root);
    const reader = path.join("lib", "ledger-push", "config.ts");
    for (const f of files) {
      const src = readFileSync(f, "utf8");
      if (/^\s*["']use client["']/.test(src)) {
        expect(src, f).not.toMatch(/CAIRN_TOKEN|@\/lib\/ledger-push\/(config|source|state|watcher)/);
      }
      if (!f.endsWith(reader)) expect(src, f).not.toMatch(/env(\.CAIRN_TOKEN_WATCH|\[\s*["'`]CAIRN_TOKEN_WATCH)/);
    }
    expect(readFileSync(path.join(root, reader), "utf8")).toContain("env[TOKEN_ENV]");
  });
});
