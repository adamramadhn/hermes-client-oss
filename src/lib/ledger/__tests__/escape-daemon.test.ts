import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { kutip, kutipPath, tampil } from "@/lib/ledger/escape";

/**
 * Kesetaraan escape klien ↔ daemon Seneschal (review #13 W1). Fixture dibangkitkan dari
 * `kutip`/`kutipPath`/`tampil` ASLI seneschal, versi saat fixture dibuat (packages/orchestrator/src/kartu/kartu.ts),
 * disimpan ber-escape JSON (sumber ASCII). Karakter uji ditulis dengan String.fromCodePoint.
 */
const DIR = path.join(__dirname, "fixtures");
const FIX = JSON.parse(readFileSync(path.join(DIR, "kutip-daemon.json"), "utf8")) as {
  kutip_cp: Record<string, string>;
  kutip_sampel: [string, string][];
  kutipPath_sampel: [string, string][];
  tampil_sampel: [string, string][];
};

const c = (n: number) => String.fromCodePoint(n);
const hex = (n: number) => n.toString(16).toUpperCase().padStart(4, "0");
const esc = (n: number) => `\\u{${hex(n)}}`;

describe("escape klien = daemon (fixture keluaran daemon)", () => {
  it.each(Object.entries(FIX.kutip_cp))("kutip(U+%s)", (h, harap) => {
    expect(kutip(c(parseInt(h, 16)))).toBe(harap);
  });

  it("kutip / kutipPath / tampil pada sampel campuran", () => {
    for (const [masuk, harap] of FIX.kutip_sampel) expect(kutip(masuk), JSON.stringify(masuk)).toBe(harap);
    for (const [masuk, harap] of FIX.kutipPath_sampel) expect(kutipPath(masuk), JSON.stringify(masuk)).toBe(harap);
    for (const [masuk, harap] of FIX.tampil_sampel) expect(tampil(masuk), JSON.stringify(masuk)).toBe(harap);
  });
});

describe("PoC review #13 W1: kutip tiruan / huruf klik / RTL di-escape", () => {
  it.each([0x301d, 0x301e, 0x2033, 0x3003, 0x02ee, 0x02dd, 0x275d, 0x01c0, 0x01c1, 0x01c2, 0x01c3])("U+%s", (n) => {
    expect(kutip(`a${c(n)}b`)).toBe(`"a${esc(n)}b"`);
  });

  it('alef " bet tidak bisa tampil seperti dua nilai berkutip', () => {
    expect(kutip(`${c(0x05d0)}" ${c(0x05d1)}`)).toBe(`"${esc(0x05d0)}\\" ${esc(0x05d1)}"`);
  });

  it("huruf/angka biasa tetap tampil apa adanya", () => {
    for (const n of [0x00e9, 0x00c4, 0x6f22, 0x0915, 0x01c5, 0x03a9, 0x0416, 0x00b2]) expect(kutip(c(n))).toBe(`"${c(n)}"`);
  });
});

describe("sapuan seluruh code point blok RTL", () => {
  const BLOK: [number, number][] = [
    [0x0590, 0x08ff],
    [0xfb1d, 0xfdff],
    [0xfe70, 0xfeff],
    [0x10800, 0x10fff],
    [0x1e800, 0x1efff],
  ];
  it.each(BLOK.map(([a, b]) => [hex(a), hex(b), a, b] as const))("U+%s..U+%s semuanya di-escape", (_a, _b, a, b) => {
    const lolos: string[] = [];
    for (let n = a; n <= b; n++) if (kutip(`x${c(n)}y`) !== `"x${esc(n)}y"`) lolos.push(hex(n));
    expect(lolos).toEqual([]);
  });

  it("batas blok: code point tepat di luar blok mengikuti daftar izin biasa", () => {
    expect(kutip(c(0x058f))).toBe(`"${esc(0x058f)}"`); // simbol mata uang (Sc), tetap di-escape
    expect(kutip(c(0x0900))).toBe(`"${esc(0x0900)}"`); // tanda kombinasi (Mn)
    expect(kutip(c(0x0905))).toBe(`"${c(0x0905)}"`); // huruf Dewanagari (Lo), LTR
  });
});

describe("sumber escape.ts memuat baris kode daemon persis dan berurutan", () => {
  it("setiap baris kode daemon ada di escape.ts dengan urutan yang sama", () => {
    const daemon = readFileSync(path.join(DIR, "escape-daemon-sumber.txt"), "utf8").split("\n").filter(Boolean);
    const klien = readFileSync(path.join(__dirname, "..", "escape.ts"), "utf8").split("\n");
    let dari = 0;
    for (const baris of daemon) {
      const i = klien.indexOf(baris, dari);
      expect(i, baris).toBeGreaterThanOrEqual(0);
      dari = i + 1;
    }
  });

  it("escape.ts tanpa karakter tak tampak / RTL mentah di sumber", () => {
    const src = readFileSync(path.join(__dirname, "..", "escape.ts"), "utf8");
    expect(src).not.toMatch(/[\p{Cf}\p{Zl}\p{Zp}\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]|(?! )\p{Zs}/u);
  });
});
