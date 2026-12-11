/**
 * KHUSUS SERVER. Konfigurasi pemantau approval Cairn → Web Push, dibaca dari env.
 *
 * Fail-closed: nilai yang kosong, tidak valid, atau berbahaya membuat pemantau
 * NONAKTIF dengan alasan yang bisa ditampilkan (tanpa nilai rahasia). Tidak ada
 * nilai bawaan diam-diam untuk input yang salah ketik.
 *
 * Token: CAIRN_TOKEN_WATCH berisi token peran **agent** Cairn (hak paling sedikit;
 * Cairn belum punya peran baca-saja). Token watch yang sama dengan token owner
 * ditolak (perbandingan lewat upstream.ts, satu-satunya pembaca env owner).
 */
import { sameAsOwnerToken } from "@/lib/ledger/upstream";
import { vaultDir } from "@/lib/vault/paths";

export interface QuietHours {
  /** Menit sejak 00:00 WIB, inklusif. */
  startMin: number;
  /** Menit sejak 00:00 WIB, eksklusif. Boleh < startMin (melewati tengah malam). */
  endMin: number;
}

export interface WatchConfig {
  url: string;
  token: string;
  pollMs: number;
  /** 0 = pengingat mati. */
  reminderEveryMs: number;
  reminderMax: number;
  /** Jam senyap WIB, hanya untuk pengingat. null = tanpa jam senyap. */
  quiet: QuietHours | null;
  /** Maksimal push dalam satu jendela geser. */
  rateMax: number;
  rateWindowMs: number;
  /** Approval baru dalam satu siklus melebihi angka ini → satu push ringkasan. */
  batchMax: number;
}

export type WatchConfigResult = { ok: true; config: WatchConfig } | { ok: false; alasan: string };

export const TOKEN_ENV = "CAIRN_TOKEN_WATCH";
/** WIB = UTC+7, tanpa DST. */
export const WIB_OFFSET_MIN = 7 * 60;

const DEFAULTS = {
  pollSeconds: 30,
  reminderHours: 4,
  reminderMax: 3,
  quiet: "22:00-07:00",
  rateMax: 6,
  rateWindowMinutes: 15,
  batchMax: 3,
} as const;

/** Semua kunci CAIRN_PUSH_* yang dikenal. Kunci lain berawalan sama = kemungkinan salah ketik. */
export const KNOWN_PUSH_ENV = [
  "CAIRN_PUSH_POLL_SECONDS",
  "CAIRN_PUSH_REMINDER_HOURS",
  "CAIRN_PUSH_REMINDER_MAX",
  "CAIRN_PUSH_QUIET_HOURS",
  "CAIRN_PUSH_RATE_MAX",
  "CAIRN_PUSH_RATE_WINDOW_MINUTES",
  "CAIRN_PUSH_BATCH_MAX",
] as const;

/**
 * Kunci env berawalan CAIRN_PUSH_ yang tidak dikenal (mis. CAIRN_PUSH_QUIET_HOUR),
 * terurut. Hanya NAMA kunci, tidak pernah nilainya. Nilai yang salah ketik sudah
 * fail-closed di watchConfigFromEnv; nama yang salah ketik membuat nilainya
 * diabaikan (bawaan dipakai), jadi diperingatkan di log.
 */
export function unknownPushEnvKeys(env: NodeJS.ProcessEnv = process.env): string[] {
  const known = new Set<string>(KNOWN_PUSH_ENV);
  return Object.keys(env)
    .filter((k) => k.startsWith("CAIRN_PUSH_") && !known.has(k))
    .map((k) => (/^[A-Z0-9_]{1,64}$/.test(k) ? k : "(nama tak wajar)"))
    .sort();
}

/** Bilangan bulat desimal ASCII murni dalam [min, max]; kosong/tidak ada → bawaan. */
function intEnv(raw: string | undefined, name: string, def: number, min: number, max: number): number | string {
  if (raw === undefined || raw === "") return def;
  if (!/^\d{1,6}$/.test(raw)) return `${name} harus bilangan bulat ${min}–${max}`;
  const n = Number(raw);
  if (n < min || n > max) return `${name} harus bilangan bulat ${min}–${max}`;
  return n;
}

/** "HH:MM-HH:MM" (WIB), atau "off". Mentah: tanpa trim. */
export function parseQuietHours(raw: string | undefined): QuietHours | null | string {
  const value = raw === undefined || raw === "" ? DEFAULTS.quiet : raw;
  if (value === "off") return null;
  const m = /^([01]\d|2[0-3]):([0-5]\d)-([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
  if (!m) return "CAIRN_PUSH_QUIET_HOURS harus berbentuk HH:MM-HH:MM (WIB) atau off";
  const startMin = Number(m[1]) * 60 + Number(m[2]);
  const endMin = Number(m[3]) * 60 + Number(m[4]);
  if (startMin === endMin) return "CAIRN_PUSH_QUIET_HOURS: jam mulai dan selesai tidak boleh sama";
  return { startMin, endMin };
}

/** CAIRN_URL wajib http(s) ke loopback, tanpa userinfo/query/fragment: token agent tidak pernah keluar mesin. */
function loopbackUrl(raw: string | undefined): string | null {
  if (!raw) return null;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (!/^https?:$/.test(u.protocol) || u.username || u.password || u.search || u.hash) return null;
  if (!["127.0.0.1", "localhost", "[::1]"].includes(u.hostname)) return null;
  return u.origin;
}

export function watchConfigFromEnv(env: NodeJS.ProcessEnv = process.env): WatchConfigResult {
  const no = (alasan: string): WatchConfigResult => ({ ok: false, alasan });
  // Path vault (state, detak, lock) tidak sah → pemantau tidak jalan dan status down dengan alasannya.
  try {
    vaultDir(env);
  } catch (e) {
    return no((e as Error).message);
  }

  const token = env[TOKEN_ENV];
  if (token === undefined || token === "") return no(`${TOKEN_ENV} belum di-set`);
  // Mentah, tanpa trim: spasi/newline dari file env yang salah tulis → tolak, jangan dipotong diam-diam.
  if (!/^[\x21-\x7e]{32,512}$/.test(token)) return no(`${TOKEN_ENV} tidak valid (minimal 32 karakter ASCII tanpa spasi)`);
  if (sameAsOwnerToken(token, env)) {
    return no(`${TOKEN_ENV} sama dengan token owner; isi dengan token peran agent`);
  }

  if (!env.CAIRN_URL) return no("CAIRN_URL belum di-set");
  const url = loopbackUrl(env.CAIRN_URL);
  if (!url) return no("CAIRN_URL harus http(s)://127.0.0.1|localhost|[::1]:PORT tanpa userinfo");

  const poll = intEnv(env.CAIRN_PUSH_POLL_SECONDS, "CAIRN_PUSH_POLL_SECONDS", DEFAULTS.pollSeconds, 10, 600);
  const remH = intEnv(env.CAIRN_PUSH_REMINDER_HOURS, "CAIRN_PUSH_REMINDER_HOURS", DEFAULTS.reminderHours, 0, 168);
  const remMax = intEnv(env.CAIRN_PUSH_REMINDER_MAX, "CAIRN_PUSH_REMINDER_MAX", DEFAULTS.reminderMax, 0, 20);
  const rateMax = intEnv(env.CAIRN_PUSH_RATE_MAX, "CAIRN_PUSH_RATE_MAX", DEFAULTS.rateMax, 1, 100);
  const rateWin = intEnv(env.CAIRN_PUSH_RATE_WINDOW_MINUTES, "CAIRN_PUSH_RATE_WINDOW_MINUTES", DEFAULTS.rateWindowMinutes, 1, 1440);
  const batch = intEnv(env.CAIRN_PUSH_BATCH_MAX, "CAIRN_PUSH_BATCH_MAX", DEFAULTS.batchMax, 1, 20);
  const quiet = parseQuietHours(env.CAIRN_PUSH_QUIET_HOURS);
  for (const v of [poll, remH, remMax, rateMax, rateWin, batch, quiet]) if (typeof v === "string") return no(v);

  return {
    ok: true,
    config: {
      url,
      token,
      pollMs: (poll as number) * 1000,
      reminderEveryMs: (remH as number) * 3_600_000,
      reminderMax: remMax as number,
      quiet: quiet as QuietHours | null,
      rateMax: rateMax as number,
      rateWindowMs: (rateWin as number) * 60_000,
      batchMax: batch as number,
    },
  };
}
