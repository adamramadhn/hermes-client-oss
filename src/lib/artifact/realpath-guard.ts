/**
 * Penjaga path NYATA (setelah symlink diselesaikan) untuk /api/artifact. Murni (tanpa I/O) agar
 * bisa diuji; route memanggil `realpath` lalu fungsi ini.
 *
 * `classifyArtifactPath` hanya melihat path yang diminta, jadi symlink di direktori mana pun
 * (mis. `/tmp/x.txt` → vault) melewati denylist-nya. Di bawah unit non-root T5 viewer ini justru
 * BISA membaca vault milik PWA sendiri (`<HERMES_HOME>/vault`: token widget, rahasia
 * `/api/vault`, langganan push) dan berkas milik prosesnya sendiri di `/proc/self/…`, jadi
 * keduanya ditolak di sini berdasarkan path nyata. `/run/credentials/` ditolak untuk berjaga bila
 * kelak ada `LoadCredential=` (unit T5 sengaja memakai `EnvironmentFile=` milik root 0600).
 */

/** Prefix path nyata yang tidak pernah dipreview, apa pun ekstensinya. */
export const REALPATH_DENY_PREFIXES = ["/proc/", "/sys/", "/dev/", "/run/credentials/"] as const;

function under(p: string, dir: string): boolean {
  const d = dir.replace(/\/+$/, "");
  return d !== "" && (p === d || p.startsWith(`${d}/`));
}

/**
 * true = path nyata dilarang. `vaultDirs` = direktori vault (sebaiknya sudah di-`realpath`, dan
 * juga bentuk aslinya bila berbeda), karena vault bisa berupa symlink di sisi host.
 */
export function realPathDenied(real: string, vaultDirs: readonly string[]): boolean {
  if (!real.startsWith("/") || real.includes("\0")) return true;
  if (REALPATH_DENY_PREFIXES.some((prefix) => under(real, prefix))) return true;
  return vaultDirs.some((dir) => under(real, dir));
}
