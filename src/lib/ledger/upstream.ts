import { scrubInternal } from "@/lib/scrub-internal";
import { aturanDikenal, type AturanKeputusan, type AturanTask, type LedgerError, type LedgerErrorKind, type Section } from "@/lib/ledger/types";

/**
 * KHUSUS SERVER. Klien REST Cairn dengan token owner dari env
 * (CAIRN_TOKEN_OWNER). Token hanya masuk header Authorization ke Cairn:
 * tidak pernah ke respons, log, atau pesan error (pesan juga disaring).
 */

export const UPSTREAM_TIMEOUT_MS = 8_000;

export interface CairnConfig {
  url: string | undefined;
  token: string | undefined;
  /**
   * Nama env dan peran token, hanya untuk pesan error. Bawaan owner
   * (proxy /ledger); pemantau push memakai CAIRN_TOKEN_WATCH (peran agent).
   */
  tokenEnv?: string;
  tokenRole?: string;
}

export function cairnConfigFromEnv(env: NodeJS.ProcessEnv = process.env): CairnConfig {
  return {
    // Tanpa default: CAIRN_URL wajib di-set (kosong → 503 config, Cairn tidak dipanggil).
    url: env.CAIRN_URL?.trim() || undefined,
    token: env.CAIRN_TOKEN_OWNER?.trim() || undefined,
  };
}

/**
 * True bila `candidate` sama dengan token owner di env. Dipakai pemantau push
 * untuk menolak CAIRN_TOKEN_WATCH yang berisi token owner, tanpa ada file lain
 * yang membaca env token owner.
 */
export function sameAsOwnerToken(candidate: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const owner = cairnConfigFromEnv(env).token;
  return Boolean(owner) && owner === candidate.trim();
}

export interface CairnClient {
  get<T>(path: string): Promise<Section<T>>;
  post<T>(path: string, body: unknown, opts?: { idempotencyKey?: string }): Promise<Section<T>>;
}

export interface CairnClientDeps {
  fetch?: typeof fetch;
  timeoutMs?: number;
  actor: string;
}

const err = (kind: LedgerErrorKind, pesan: string): { ok: false; error: LedgerError } => ({
  ok: false,
  error: { kind, pesan },
});

/** Menyaring nilai rahasia dari teks apa pun yang bisa keluar ke client/log. */
export function redact(text: string, secrets: readonly (string | undefined)[]): string {
  let out = text;
  for (const s of secrets) if (s && s.length >= 4) out = out.split(s).join("[disembunyikan]");
  return out;
}

/** Lapis kedua penyaring alamat internal (pesan Cairn sudah disaring di sumbernya). */
export { scrubInternal };

const aturanDari = (json: unknown): AturanKeputusan | AturanTask | undefined => {
  const detail = json && typeof json === "object" ? (json as { error?: { detail?: unknown } }).error?.detail : undefined;
  const aturan = detail && typeof detail === "object" ? (detail as { aturan?: unknown }).aturan : undefined;
  return aturanDikenal(aturan) ? aturan : undefined;
};

function baseUrl(raw: string | undefined): URL | null {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if (!/^https?:$/.test(u.protocol) || u.username || u.password) return null;
    return u;
  } catch {
    return null;
  }
}

function kindForStatus(status: number): LedgerErrorKind {
  if (status === 401) return "auth";
  if (status === 403) return "forbidden";
  if (status === 404) return "notfound";
  if (status === 409) return "conflict";
  if (status === 422) return "validation";
  return "upstream";
}

const pesanStatus = (kind: LedgerErrorKind, tokenEnv: string, tokenRole: string): string | undefined =>
  kind === "auth"
    ? `Cairn menolak token ${tokenRole} (401). Periksa ${tokenEnv} di server.`
    : kind === "forbidden"
      ? "Cairn menolak aksi ini (403)"
      : undefined;

export function createCairnClient(cfg: CairnConfig, deps: CairnClientDeps): CairnClient {
  const doFetch = deps.fetch ?? fetch;
  const timeoutMs = deps.timeoutMs ?? UPSTREAM_TIMEOUT_MS;
  const base = baseUrl(cfg.url);
  const clean = (s: string) => scrubInternal(redact(s, [cfg.token]));
  const tokenEnv = cfg.tokenEnv ?? "CAIRN_TOKEN_OWNER";
  const tokenRole = cfg.tokenRole ?? "owner";

  async function call<T>(method: "GET" | "POST", path: string, body?: unknown, idem?: string): Promise<Section<T>> {
    if (!cfg.token) return err("config", `${tokenEnv} belum di-set di server`);
    if (!base) return err("config", cfg.url ? "CAIRN_URL tidak valid" : "CAIRN_URL belum di-set di server");
    const target = new URL(path, base);
    const headers: Record<string, string> = {
      authorization: `Bearer ${cfg.token}`,
      accept: "application/json",
      "x-cairn-actor": deps.actor,
    };
    if (body !== undefined) headers["content-type"] = "application/json";
    if (idem) headers["idempotency-key"] = idem;

    let res: Response;
    try {
      res = await doFetch(target, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      const name = e instanceof Error ? e.name : "";
      if (name === "TimeoutError" || name === "AbortError") {
        return err("timeout", `Cairn tidak menjawab dalam ${Math.round(timeoutMs / 1000)} detik`);
      }
      return err("unreachable", "Cairn tidak terjangkau");
    }

    let json: unknown = undefined;
    try {
      json = await res.json();
    } catch {
      /* body bukan JSON */
    }

    if (!res.ok) {
      const kind = kindForStatus(res.status);
      const cairnPesan =
        json && typeof json === "object" && "error" in json
          ? (json as { error?: { pesan?: unknown } }).error?.pesan
          : undefined;
      const detail = typeof cairnPesan === "string" ? cairnPesan.slice(0, 300) : "";
      const pesan =
        pesanStatus(kind, tokenEnv, tokenRole) ??
        (kind === "upstream" ? `Cairn menjawab ${res.status}` : detail || `Cairn menjawab ${res.status}`);
      const failure = err(kind, clean(kind === "forbidden" && detail ? `${pesan}: ${detail}` : pesan));
      const aturan = kind === "conflict" || kind === "validation" ? aturanDari(json) : undefined;
      if (aturan) failure.error.aturan = aturan;
      return failure;
    }
    if (json === undefined) return err("upstream", "respons Cairn bukan JSON");
    return { ok: true, data: json as T };
  }

  return {
    get: (path) => call("GET", path),
    post: (path, body, opts) => call("POST", path, body, opts?.idempotencyKey),
  };
}
