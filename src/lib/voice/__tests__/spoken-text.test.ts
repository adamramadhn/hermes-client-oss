import { describe, expect, it } from "vitest";

import { normalizeSpokenText } from "@/lib/voice/spoken-text";

describe("normalizeSpokenText — emoji/simbol grafis", () => {
  it("strips emoji and pictographs", () => {
    expect(normalizeSpokenText("Sukses 🎉 mantap")).toBe("Sukses mantap");
    expect(normalizeSpokenText("Selesai ✅ cek 👍")).toBe("Selesai cek");
  });

  it("strips arrows, dingbats and variation selectors", () => {
    expect(normalizeSpokenText("Arah → kanan")).toBe("Arah kanan");
    expect(normalizeSpokenText("Langkah ⇨ dua ➡️")).toBe("Langkah dua");
    expect(normalizeSpokenText("Bendera 🇮🇩 naik")).toBe("Bendera naik");
  });
});

describe("normalizeSpokenText — singkatan whole-word", () => {
  it("expands dkk./dll./dst.", () => {
    expect(normalizeSpokenText("Itemnya selesai dkk. dan lengkap dst. hari ini")).toBe(
      "Itemnya selesai dan lain lain dan lengkap dan sebagainya hari ini"
    );
    expect(normalizeSpokenText("Kirim berkas dll. ke kantor")).toBe(
      "Kirim berkas dan lain lain ke kantor"
    );
  });

  it("expands s.d. keeping the closing dot only when it ends the clause", () => {
    expect(normalizeSpokenText("Antara Senin s.d. Jumat")).toBe("Antara Senin sampai dengan Jumat");
  });

  it("expands utk/dgn without dots", () => {
    expect(normalizeSpokenText("Kirim utk Budi dgn kurir")).toBe("Kirim untuk Budi dengan kurir");
    // whole-word only: not inside a longer word
    expect(normalizeSpokenText("gedung utama")).toBe("gedung utama");
  });

  it("expands No./Jl./vs.", () => {
    expect(normalizeSpokenText("Toko di Jl. Sudirman No. 5")).toBe("Toko di jalan Sudirman nomor 5");
    expect(normalizeSpokenText("A vs. B")).toBe("A versus B");
  });

  it("expands jt./rb. outside the Rp rule", () => {
    expect(normalizeSpokenText("Upah 3 jt. naik")).toBe("Upah 3 juta naik");
    expect(normalizeSpokenText("Gaji 500 rb. bulan ini")).toBe("Gaji 500 ribu bulan ini");
  });
});

describe("normalizeSpokenText — rupiah", () => {
  it("expands all three spellings", () => {
    expect(normalizeSpokenText("Rp15.000")).toBe("15.000 rupiah");
    expect(normalizeSpokenText("Rp 15.000")).toBe("15.000 rupiah");
    expect(normalizeSpokenText("Rp. 15.000")).toBe("15.000 rupiah");
  });

  it("keeps the clause comma / sentence dot outside the amount", () => {
    expect(normalizeSpokenText("Rp 15.000, diskon")).toBe("15.000 rupiah, diskon");
    expect(normalizeSpokenText("Total Rp 25.000.")).toBe("Total 25.000 rupiah.");
  });

  it("expands magnitude with the amount", () => {
    expect(normalizeSpokenText("Harganya Rp2 jt")).toBe("Harganya 2 juta rupiah");
    expect(normalizeSpokenText("Mulai Rp 500 rb saja")).toBe("Mulai 500 ribu rupiah saja");
    expect(normalizeSpokenText("Rp1.500.000 s.d. Rp2 jt")).toBe(
      "1.500.000 rupiah sampai dengan 2 juta rupiah"
    );
  });

  it("keeps decimals and plain amounts intact", () => {
    expect(normalizeSpokenText("Rp15.000,5")).toBe("15.000,5 rupiah");
    expect(normalizeSpokenText("Rp15000")).toBe("15000 rupiah");
    // "Rp" without digits is not an amount
    expect(normalizeSpokenText("simbol Rp itu rupiah")).toBe("simbol Rp itu rupiah");
  });
});

describe("normalizeSpokenText — persen & satuan", () => {
  it("expands % only after a digit", () => {
    expect(normalizeSpokenText("Diskon 25%")).toBe("Diskon 25 persen");
    expect(normalizeSpokenText("25%, hampir habis")).toBe("25 persen, hampir habis");
    expect(normalizeSpokenText("tanda % saja")).toBe("tanda % saja");
  });

  it("expands storage/distance/weight units right after a digit", () => {
    expect(normalizeSpokenText("Kuota 5GB")).toBe("Kuota 5 gigabait");
    expect(normalizeSpokenText("Unduh 2 MB, simpan 500 KB")).toBe(
      "Unduh 2 megabait, simpan 500 kilobait"
    );
    expect(normalizeSpokenText("Cadangan 1 TB")).toBe("Cadangan 1 terabait");
    expect(normalizeSpokenText("Jarak 10 km, berat 3 kg")).toBe("Jarak 10 kilometer, berat 3 kilogram");
  });

  it("expands degrees", () => {
    expect(normalizeSpokenText("Suhu 30°C")).toBe("Suhu 30 derajat celsius");
    expect(normalizeSpokenText("Kemiringan 45°")).toBe("Kemiringan 45 derajat");
  });

  it("leaves units without a leading digit untouched", () => {
    expect(normalizeSpokenText("saldo bank GB besar")).toBe("saldo bank GB besar");
    expect(normalizeSpokenText("jalur KM_awal")).toBe("jalur KM_awal");
  });
});

describe("normalizeSpokenText — simbol & brand", () => {
  it("reads & and + as words", () => {
    expect(normalizeSpokenText("A & B")).toBe("A dan B");
    expect(normalizeSpokenText("2+3")).toBe("2 plus 3");
  });

  it("expands the brand lexicon whole-word", () => {
    expect(normalizeSpokenText("ShiftLive dan ShiftStock")).toBe("Syift Live dan Syift Stok");
    expect(normalizeSpokenText("shifttwin jalan di instabox")).toBe("Syift Twin jalan di Insta Boks");
    expect(normalizeSpokenText("Repo hermes-client sudah jalan")).toBe("Repo Hermes Client sudah jalan");
    // case-insensitive whole word
    expect(normalizeSpokenText("SHIFTLIVE")).toBe("Syift Live");
    // "Hermes" alone never changes
    expect(normalizeSpokenText("Hermes menjawab")).toBe("Hermes menjawab");
    expect(normalizeSpokenText("hermes-client vs. Hermes")).toBe("Hermes Client versus Hermes");
  });
});

describe("normalizeSpokenText — kerapian", () => {
  it("collapses double spaces and trims", () => {
    expect(normalizeSpokenText("  satu   dua  ")).toBe("satu dua");
    expect(normalizeSpokenText("emoji 👋 , lanjut")).toBe("emoji , lanjut");
  });

  it("is idempotent", () => {
    const sample = "Rp1.500.000 s.d. Rp2 jt — ShiftLive 5GB, 25%, Jl. No. 3 & InstaBox";
    expect(normalizeSpokenText(normalizeSpokenText(sample))).toBe(normalizeSpokenText(sample));
  });
});
