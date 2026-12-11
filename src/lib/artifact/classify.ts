/**
 * Klasifikasi artifact untuk viewer Inspector: murni, client-safe (tanpa
 * node:path/fs) sehingga bisa diimpor langsung oleh route + vitest.
 *
 * Ekstensi yang dikenali → { ok:true, kind, mime }. Ekstensi di luar daftar
 * → ok:false 415 (dianggap biner); route /api/artifact melakukan sniff 8KB
 * pertama dan menurunkannya jadi "text" bila tidak ada byte 0x00.
 */

export type ArtifactKind = "image" | "html" | "text";

export type ArtifactClassification =
  | { ok: true; kind: ArtifactKind; mime: string; extension: string }
  | { ok: false; reason: string; status: 400 | 403 | 415 };

/** ext (lowercase, berkoma) → mime untuk data URL gambar. */
export const ARTIFACT_IMAGE_EXTENSIONS: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".svg": "image/svg+xml",
};

/** ext → mime untuk html (dirender via iframe srcDoc). */
export const ARTIFACT_HTML_EXTENSIONS: Record<string, string> = {
  ".html": "text/html",
  ".htm": "text/html",
};

/** ext → mime untuk teks/kode (dirender via SimpleCodeBlock). */
export const ARTIFACT_TEXT_EXTENSIONS: Record<string, string> = {
  ".md": "text/markdown",
  ".txt": "text/plain",
  ".json": "application/json",
  ".ts": "text/plain",
  ".tsx": "text/plain",
  ".js": "text/plain",
  ".jsx": "text/plain",
  ".py": "text/plain",
  ".sh": "text/plain",
  ".css": "text/css",
  ".scss": "text/css",
  ".yaml": "text/plain",
  ".yml": "text/plain",
  ".toml": "text/plain",
  ".csv": "text/csv",
  ".log": "text/plain",
  ".ini": "text/plain",
  ".conf": "text/plain",
  ".xml": "text/xml",
};

/** Prefix yang tidak boleh dibaca via viewer (kredensial, token, push subs). */
const DENYLIST_PREFIXES = ["/root/.hermes/vault/"];

function lastSegment(p: string): string {
  const trimmed = p.replace(/\/+$/, "");
  const slash = trimmed.lastIndexOf("/");
  return slash === -1 ? trimmed : trimmed.slice(slash + 1);
}

function isDenylisted(pathname: string): boolean {
  if (DENYLIST_PREFIXES.some((prefix) => pathname.startsWith(prefix))) return true;
  const base = lastSegment(pathname);
  if (base === ".env" || base.startsWith(".env.")) return true;
  if (base.startsWith("session-token")) return true;
  if (base === "pwa-push-subs.json" || base === "pwa-t3-links.json") return true;
  return false;
}

/** ".tsx" | ".md" | "" — lowercase; dotfile (.env) dianggap tanpa ekstensi. */
export function artifactExtension(pathname: string): string {
  const base = lastSegment(pathname);
  const dot = base.lastIndexOf(".");
  return dot <= 0 ? "" : base.slice(dot).toLowerCase();
}

/**
 * Klasifikasi murni berdasarkan path saja (tanpa I/O). Urutan cek:
 * absolut/null-byte (400) → denylist (403) → ekstensi (image/html/text),
 * ekstensi tak dikenal → 415 bila ternyata biner.
 */
export function classifyArtifactPath(pathname: string): ArtifactClassification {
  if (!pathname || !pathname.startsWith("/")) {
    return { ok: false, reason: "Path harus absolut", status: 400 };
  }
  if (pathname.includes("\0")) {
    return { ok: false, reason: "Path tidak valid", status: 400 };
  }
  if (isDenylisted(pathname)) {
    return { ok: false, reason: "Path dilarang", status: 403 };
  }
  const extension = artifactExtension(pathname);
  const image = ARTIFACT_IMAGE_EXTENSIONS[extension];
  if (image) return { ok: true, kind: "image", mime: image, extension };
  const html = ARTIFACT_HTML_EXTENSIONS[extension];
  if (html) return { ok: true, kind: "html", mime: html, extension };
  const text = ARTIFACT_TEXT_EXTENSIONS[extension];
  if (text) return { ok: true, kind: "text", mime: text, extension };
  return { ok: false, reason: "File biner tidak bisa dipreview", status: 415 };
}

/** Lang untuk SimpleCodeBlock: ekstensi tanpa titik + alias umum. */
export function artifactCodeLang(name: string): string {
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return "text";
  const ext = name.slice(dot + 1).toLowerCase();
  if (ext === "yml") return "yaml";
  if (ext === "htm") return "html";
  return ext || "text";
}
