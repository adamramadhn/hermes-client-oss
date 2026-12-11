import { describe, expect, it } from "vitest";

import { scrubInternal } from "@/lib/ledger/upstream";

const X = "[alamat disembunyikan]";

describe("scrubInternal", () => {
  it.each([
    ["URL http", "gagal http://10.0.3.7:7421/ledger/x lagi", `gagal ${X} lagi`],
    ["URL https dengan userinfo", "https://u:p@cairn.lan:7421/a?b=1", X],
    ["IPv4 + port", "connect ECONNREFUSED 127.0.0.1:7421", `connect ECONNREFUSED ${X}`],
    ["IPv4 tanpa port", "ke 192.168.1.5 gagal", `ke ${X} gagal`],
    ["IPv6 + port", "ke [::1]:7421 gagal", `ke ${X} gagal`],
    ["localhost:port", "localhost:7420 mati", `${X} mati`],
    ["host.domain:port", "cairn.internal.lan:7421", X],
    ["IPv4 akhir kalimat", "gagal ke 10.0.0.5.", `gagal ke ${X}.`],
    ["IPv4 setelah @", "u@172.16.0.9 menolak", `u@${X} menolak`],
    ["IPv4 + port walau diawali 'versi'", "versi 10.0.0.5:7421", `versi ${X}`],
    ["IPv4 dalam nama host nip.io", "10.0.0.5.nip.io", `${X}.nip.io`],
    ["0.0.0.0:port", "listen 0.0.0.0:3000", `listen ${X}`],
    // pengecualian versi hanya `versi`/`version`, dan tidak untuk rentang non-publik
    ["'rev' + IP privat", "rev 192.168.1.1", `rev ${X}`],
    ["'v' + IP privat", "v 10.0.0.5", `v ${X}`],
    ["'ver=' + IP privat", "ver=172.16.0.1", `ver=${X}`],
    ["'version:' + IP privat", "version: 10.0.0.5", `version: ${X}`],
    ["'versi' + loopback", "versi 127.0.0.1", `versi ${X}`],
    ["'versi' + CGNAT", "versi 100.100.1.2", `versi ${X}`],
    ["'rev' + IP publik", "rev 203.0.113.1", `rev ${X}`],
  ])("menyaring %s", (_n, masuk, keluar) => expect(scrubInternal(masuk)).toBe(keluar));

  it.each([
    "APR-1 sudah diputuskan oleh owner:lain@contoh.id (tolak)",
    "approval APR-12 sudah digantikan APR-13; putuskan approval terbaru",
    "task:T-5 menahan rilis, versi 0123456789abcdef",
    "Cairn menolak aksi ini (403): peran agent tidak boleh",
    "catatan wajib untuk Tolak",
    // string versi a.b.c.d (bukan alamat)
    "versi 198.51.100.4 tidak didukung",
    "butuh version: 203.0.113.1",
    "rilis v198.51.100.4",
    "Chrome 131.0.6778.85",
    "deret 198.51.100.4.5 bukan IP",
    "oktet 300.1.2.3 tidak sah",
  ])("tidak mengubah pesan biasa: %s", (teks) => expect(scrubInternal(teks)).toBe(teks));

  it("input sangat panjang: dipotong sebelum regex, cepat, tanpa sisa potongan alamat", () => {
    for (const unit of ["a.", "1.1.1.", "a:", "[::", "http://x"]) {
      const big = unit.repeat(100_000) + ":1";
      const t0 = performance.now();
      const out = scrubInternal(big);
      expect(performance.now() - t0).toBeLessThan(200);
      expect(out.length).toBeLessThanOrEqual(2001);
    }
    const cut = `${"x ".repeat(995)}gagal 10.0.0.123:7421`;
    const out = scrubInternal(cut);
    expect(out).not.toMatch(/10\.0\.0/);
    expect(out.endsWith("…")).toBe(true);
  });
});
