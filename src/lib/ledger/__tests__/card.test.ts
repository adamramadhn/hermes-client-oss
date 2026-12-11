import { describe, expect, it } from "vitest";

import { autoDigest, noteRequired, toApprovalCard } from "@/lib/ledger/card";
import type { CairnApproval, CairnPending } from "@/lib/ledger/types";

const DIGEST =
  "Tujuan: Aplikasi kerangka: login dan satu layar.\nKondisi: 6 task (3 review, 2 blocked); antrean: 1 ready.\nKeputusan terakhir: belum ada.\nPending terbuka: 4. Approval menunggu: 2.";

function approval(over: Partial<CairnApproval> = {}): CairnApproval {
  return {
    id: "APR-10",
    project: "PRJ-1",
    task: "T-6",
    jenis: "spec",
    kartu: {},
    status: "waiting",
    keputusan: null,
    catatan: null,
    pending: null,
    gerbang: null,
    dibuat: "2026-12-04T00:00:00.000Z",
    ...over,
  };
}

function pending(id: string, blocking_for: string): CairnPending {
  return {
    id,
    project: "PRJ-1",
    task_asal: "T-1",
    judul: id,
    alasan: "-",
    blocking_for,
    status: "open",
    waivers: [],
    dibuat: "2026-12-04T00:00:00.000Z",
  };
}

const okDigest = { ok: true as const, data: { project: "PRJ-1", nama: "Kerangka", digest: DIGEST, dihitung: "x" } };

describe("autoDigest", () => {
  it("mengambil baris Tujuan dan Kondisi sebagai dua kalimat", () => {
    expect(autoDigest(DIGEST)).toBe(
      "Aplikasi kerangka: login dan satu layar. Kondisi: 6 task (3 review, 2 blocked); antrean: 1 ready."
    );
  });
  it("toleran terhadap format tak dikenal dan string kosong", () => {
    expect(autoDigest("Satu baris saja")).toBe("Satu baris saja.");
    expect(autoDigest("")).toBeNull();
  });
});

describe("toApprovalCard", () => {
  it("memetakan kartu lengkap dan menandai digest dari kartu", () => {
    const card = toApprovalCard(
      approval({
        kartu: {
          digest: "Hampir rilis. Login sudah merged.",
          keputusan: "Setujui spec?",
          konteks: "Klien minta",
          opsi: ["A", "B", 3, null],
          dampak: "Satu tabel",
          pending_terkait: ["PND-2", "bukan-id", "PND-1"],
        },
      }),
      { projectName: "Kerangka", digest: okDigest, openPending: [] }
    );
    expect(card).toMatchObject({
      proyek: "Kerangka",
      digest: { teks: "Hampir rilis. Login sudah merged.", sumber: "kartu" },
      keputusan: "Setujui spec?",
      konteks: "Klien minta",
      opsi: ["A", "B", "3"],
      dampak: "Satu tabel",
      pendingTerkait: ["PND-1", "PND-2"],
    });
  });

  it("kartu string menjadi Keputusan; digest otomatis ditandai", () => {
    const card = toApprovalCard(approval({ kartu: "Izinkan kirim email?" }), {
      projectName: "Kerangka",
      digest: okDigest,
      openPending: [],
    });
    expect(card.keputusan).toBe("Izinkan kirim email?");
    expect(card.konteks).toBeNull();
    expect(card.opsi).toEqual([]);
    expect(card.digest.sumber).toBe("otomatis");
  });

  it("digest gagal dimuat → tak-tersedia, kartu tetap terbentuk", () => {
    const card = toApprovalCard(approval({ kartu: { keputusan: "X" } }), {
      projectName: undefined,
      digest: { ok: false, error: { kind: "timeout", pesan: "habis waktu" } },
      openPending: [],
    });
    expect(card.digest).toEqual({ teks: null, sumber: "tak-tersedia" });
    expect(card.proyek).toBe("PRJ-1");
    expect(card.keputusan).toBe("X");
  });

  it("kartu bertipe aneh tidak melempar", () => {
    for (const kartu of [null, 42, ["a"], { keputusan: { nested: 1 } }]) {
      const card = toApprovalCard(approval({ kartu }), { projectName: "K", digest: undefined, openPending: [] });
      expect(card.keputusan === null || typeof card.keputusan === "string").toBe(true);
    }
  });

  it("pending terkait = pending tunda + penahan task + kartu, tanpa duplikat", () => {
    const card = toApprovalCard(
      approval({ jenis: "tunda", task: "T-5", pending: "PND-2", gerbang: "task", kartu: { pending_terkait: "PND-2" } }),
      {
        projectName: "K",
        digest: okDigest,
        openPending: [pending("PND-2", "task:T-5"), pending("PND-7", "task:T-5"), pending("PND-1", "rilis")],
      }
    );
    expect(card.pendingTerkait).toEqual(["PND-2", "PND-7"]);
  });
});

describe("noteRequired", () => {
  it("wajib untuk tolak dan untuk setuju pada tunda", () => {
    expect(noteRequired("spec", "tolak")).toBe(true);
    expect(noteRequired("tunda", "setuju")).toBe(true);
    expect(noteRequired("tunda", "tolak")).toBe(true);
    expect(noteRequired("spec", "setuju")).toBe(false);
    expect(noteRequired("sensitif", "setuju")).toBe(false);
  });
});

describe("data dari Cairn vs isi kartu", () => {
  it("task, judul task, pending, dan gerbang diambil dari approval + konteks Cairn", () => {
    const card = toApprovalCard(
      approval({ jenis: "tunda", task: "T-6", pending: "PND-2", gerbang: "rilis", kartu: { keputusan: "Lanjut?" } }),
      { projectName: "Kerangka", taskTitle: "Lupa kata sandi", digest: okDigest, openPending: [pending("PND-2", "rilis")] }
    );
    expect(card.task).toBe("T-6");
    expect(card.taskJudul).toBe("Lupa kata sandi");
    expect(card.pending).toEqual({ id: "PND-2", judul: "PND-2" });
    expect(card.gerbang).toBe("rilis");
  });

  it("agent tidak bisa menimpa field Cairn lewat kartu", () => {
    const card = toApprovalCard(
      approval({
        jenis: "sensitif",
        task: "T-6",
        kartu: { id: "APR-1", jenis: "spec", task: "T-99", taskJudul: "Typo kecil", pending: { id: "PND-9" }, gerbang: "task" },
      }),
      { projectName: "Kerangka", taskTitle: "Kirim email ke donatur", digest: okDigest, openPending: [] }
    );
    expect(card.id).toBe("APR-10");
    expect(card.jenis).toBe("sensitif");
    expect(card.task).toBe("T-6");
    expect(card.taskJudul).toBe("Kirim email ke donatur");
    expect(card.pending).toBeNull();
    expect(card.gerbang).toBeNull();
  });

  it("judul tak diketahui → null (pending tidak open, task tak ada di daftar)", () => {
    const card = toApprovalCard(approval({ pending: "PND-7", gerbang: "task" }), {
      projectName: "Kerangka",
      digest: okDigest,
      openPending: [],
    });
    expect(card.taskJudul).toBeNull();
    expect(card.pending).toEqual({ id: "PND-7", judul: null });
  });
});

describe("toApprovalCard: versi dan digantikan_oleh", () => {
  const ctx = { projectName: "Kerangka", digest: undefined, openPending: [] as CairnPending[] };

  it("versi 16 heks dibawa ke kartu", () => {
    expect(toApprovalCard(approval({ versi: "0123456789abcdef" }), ctx).versi).toBe("0123456789abcdef");
  });

  it("tanpa versi (Cairn lama) → null", () => {
    expect(toApprovalCard(approval(), ctx).versi).toBeNull();
  });

  it.each(["", "ABCDEF0123456789", "0123", "0123456789abcdef0", "zzzzzzzzzzzzzzzz"])("versi berbentuk salah %j → null (tidak diteruskan)", (versi) => {
    expect(toApprovalCard(approval({ versi }), ctx).versi).toBeNull();
  });

  it("versi bukan string → null", () => {
    expect(toApprovalCard(approval({ versi: 42 as unknown as string }), ctx).versi).toBeNull();
  });

  it("digantikan_oleh terisi → digantikan + id pengganti", () => {
    const c = toApprovalCard(approval({ digantikan_oleh: "APR-12" }), ctx);
    expect(c.digantikan).toBe(true);
    expect(c.digantikanOleh).toBe("APR-12");
  });

  it("digantikan_oleh null / kosong / absen → tidak digantikan", () => {
    for (const v of [null, "", undefined]) {
      const c = toApprovalCard(approval({ digantikan_oleh: v }), ctx);
      expect(c.digantikan).toBe(false);
      expect(c.digantikanOleh).toBeNull();
    }
  });

  it("digantikan_oleh berbentuk aneh → tetap digantikan (aman), id tidak ditampilkan", () => {
    const c = toApprovalCard(approval({ digantikan_oleh: "<img src=x>" }), ctx);
    expect(c.digantikan).toBe(true);
    expect(c.digantikanOleh).toBeNull();
  });
});
