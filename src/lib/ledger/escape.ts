/**
 * Escape teks tak tepercaya untuk layar /ledger. `tampil`, `tampilParagraf`,
 * `kutip`, `kutipPath`, `kutipMentah`, `keEscape`, `RE_TAK_TAMPAK`,
 * `RE_BLOK_RTL`, dan `RE_BUKAN_IZIN_KUTIP` adalah salinan PERSIS daemon
 * Seneschal (seneschal, versi saat fixture dibuat, packages/orchestrator/src/kartu/kartu.ts;
 * docs/kartu-approval.md "Teks tampil"), dijaga tes kesetaraan
 * (__tests__/escape-daemon.test.ts: fixture keluaran daemon + sapuan blok RTL +
 * pemeriksaan teks sumber). Perubahan escape di daemon WAJIB disalin ke sini.
 *
 * Daemon sudah meng-escape `keputusan`/`konteks`/`opsi`/`dampak`/`diffstat`; kunci
 * terstruktur (kriteria, judul anak, glob cakupan, path berkas sensitif, rencana)
 * dan judul dari Cairn (task, pending, proyek: bisa ditulis token `agent`) masih
 * mentah, jadi di-escape di sini. `tampil`/`tampilParagraf` idempoten: hasilnya
 * tidak lagi memuat karakter yang mereka escape, jadi teks yang sudah di-escape
 * daemon tidak berubah.
 *
 * Sumber berkas ini sengaja ASCII (kecuali tanda baca di komentar); karakter
 * khusus hanya ditulis sebagai escape `\u…`. Hasil SELALU dirender sebagai teks
 * React (tidak pernah HTML).
 */

/**
 * Karakter yang bisa menipu pembaca: kontrol (termasuk `\n`/`\t`), format (bidi
 * U+202E, ZWSP, ZWJ), U+2028/2029, default-ignorable, surrogate tunggal, tanda
 * kombinasi (zalgo), private use, belum ditetapkan, dan spasi non-ASCII.
 */
const RE_TAK_TAMPAK =
  /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\p{Cs}\p{M}\p{Co}\p{Cn}]|(?! )\p{Zs}/gu;
const keEscape = (c: string) =>
  `\\u{${(c.codePointAt(0) as number).toString(16).toUpperCase().padStart(4, "0")}}`;

/** Satu baris tampilan: SEMUA karakter tak tampak (termasuk `\n`) jadi `\u{XXXX}` yang terlihat. */
export const tampil = (s: string): string => s.replace(RE_TAK_TAMPAK, keEscape);

/** Paragraf: `\n` dipertahankan (render dengan `whitespace-pre-line`), karakter tak tampak lain di-escape. */
export const tampilParagraf = (s: string): string => s.split("\n").map(tampil).join("\n");

// ── Disalin PERSIS dari seneschal (versi saat fixture dibuat) packages/orchestrator/src/kartu/kartu.ts (kutipMentah … kutip). ──
const kutipMentah = (s: string) => s.replace(/[\\"]/g, (c) => `\\${c}`);
/**
 * Blok bawaan kanan-ke-kiri (bidi R/AL/AN menurut baris `@missing` DerivedBidiClass UCD): huruf/angka di
 * sini membalik urutan tampil teks netral di sekitarnya, termasuk `\"`, jadi U+05D0 `" ` U+05D1 (alef, kutip, spasi, bet) bisa tampil seperti
 * dua nilai berkutip (review #74 S2). Berbasis BLOK, bukan nama aksara (review #74 r1 W1): aksara RTL
 * baru yang dikenal runtime (mis. Sidetic, Unicode 17) dan angka Siyaq (`Script=Common`, bidi AL) ikut
 * tertangkap, jadi gagal-tertutup terhadap versi Unicode runtime. Diverifikasi terhadap UCD 17.0: semua
 * huruf/angka R/AL/AN ada di blok ini dan tak ada huruf/angka bidi L di dalamnya.
 */
const RE_BLOK_RTL = String.raw`[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF\u{10800}-\u{10FFF}\u{1E800}-\u{1EFFF}]`;
/**
 * Teks tak tepercaya DIKUTIP ala JSON (`"…"`, `\"` dan `\\` di-escape) dengan DAFTAR IZIN (review #70
 * A1): hanya ASCII cetak dan huruf/angka (`\p{Lu}\p{Ll}\p{Lt}\p{Lo}\p{N}`) tampil apa adanya; SEMUA
 * lainnya `\u{XXXX}` (kutip tiruan apa pun: U+FF02, U+201C/D, U+301D–301F, U+2033, U+3003, U+05F4,
 * huruf pengubah `\p{Lm}` seperti U+02BA/U+02EE, simbol U+02DD/U+275D, tanda kombinasi, spasi
 * non-ASCII, kontrol/format). Dikecualikan dari izin walau huruf (review #74): default-ignorable
 * (`\p{Lo}` pengisi Hangul U+115F, U+1160, U+3164, U+FFA0 yang tampil kosong), huruf/angka aksara
 * blok kanan-ke-kiri (`RE_BLOK_RTL`), dan huruf klik U+01C0–U+01C3 yang mirip `|`/`!`. Karena `\` sendiri
 * di-escape, hasilnya reversibel dan tak ambigu: satu nilai tak bisa tampil seperti dua.
 */
const RE_BUKAN_IZIN_KUTIP = new RegExp(
  [
    String.raw`[^\x20-\x7E\p{Lu}\p{Ll}\p{Lt}\p{Lo}\p{N}]`,
    String.raw`\p{Default_Ignorable_Code_Point}`,
    String.raw`[\u01C0-\u01C3]`,
    RE_BLOK_RTL,
  ].join("|"),
  "gu",
);
export const kutip = (s: string): string =>
  `"${kutipMentah(s).replace(RE_BUKAN_IZIN_KUTIP, keEscape)}"`;
const RE_BUKAN_ASCII_CETAK = /[^\x20-\x7E]/gu;
/** Path dari diff / glob cakupan: hanya ASCII cetak apa adanya, SEMUA lainnya `\u{XXXX}`, dikutip ala JSON. */
export const kutipPath = (p: string): string =>
  `"${kutipMentah(p).replace(RE_BUKAN_ASCII_CETAK, keEscape)}"`;

/** Nilai Cairn tak tepercaya (judul task/pending/proyek, alasan, repo) → satu baris aman; non-string → "". */
export const teksAman = (x: unknown): string => (typeof x === "string" ? tampil(x) : "");

/** Seperti `teksAman`, tetapi `\n` dipertahankan (alasan pending, dll.). */
export const paragrafAman = (x: unknown): string => (typeof x === "string" ? tampilParagraf(x) : "");
