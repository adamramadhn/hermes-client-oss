/**
 * Menyaring alamat internal (URL, IPv4/IPv6, localhost, host:port) dari teks yang bisa
 * keluar ke client. Dipakai proxy Cairn (ledger) dan proxy gateway Hermes.
 *
 * Panjang: teks dipotong ke MAX_SCRUB_CHARS SEBELUM regex dijalankan (beberapa pola
 * berperilaku kuadratik pada input sangat panjang). Token terakhir yang terpotong dibuang
 * seluruhnya agar tidak menyisakan potongan alamat yang tak lagi cocok pola.
 *
 * IPv4: hanya oktet sah (0–255), tepat empat bagian (bukan potongan deret bertitik
 * yang lebih panjang seperti `198.51.100.4.5`). Agar string versi `a.b.c.d` tidak ikut
 * tersensor, empat-bagian TANPA port yang diawali `versi`/`version` dibiarkan —
 * KECUALI rentang privat/loopback/link-local/CGNAT/0.0.0.0, yang selalu disaring.
 * Dengan port selalu disaring.
 */
const X = "[alamat disembunyikan]";
export const MAX_SCRUB_CHARS = 2000;
const OCTET = "(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)";
const IPV4 = new RegExp(`(?<![\\w.])(?:${OCTET}\\.){3}${OCTET}(:\\d{1,5})?(?!\\.?\\d)`, "g");
const VERSION_PREFIX = /\b(?:versi|version)\s*[:=]?\s*$/i;

function isNonPublicIPv4(ip: string): boolean {
  const [a, b] = ip.split(".").map(Number);
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
  );
}

function capLength(text: string): string {
  if (text.length <= MAX_SCRUB_CHARS) return text;
  return `${text.slice(0, MAX_SCRUB_CHARS).replace(/\S*$/, "")}…`;
}

export function scrubInternal(text: string): string {
  return capLength(text)
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, X)
    .replace(/\[[0-9a-f:]*:[0-9a-f:]*\](?::\d{1,5})?/gi, X)
    .replace(IPV4, (m: string, port: string | undefined, offset: number, all: string) =>
      !port && !isNonPublicIPv4(m) && VERSION_PREFIX.test(all.slice(Math.max(0, offset - 12), offset)) ? m : X
    )
    .replace(/\blocalhost(?::\d{1,5})?\b/gi, X)
    .replace(/\b(?:[a-z0-9-]+\.)+[a-z]{2,}:\d{1,5}\b/gi, X);
}
