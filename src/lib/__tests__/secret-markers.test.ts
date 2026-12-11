import { describe, expect, it } from "vitest";

import {
  decodeSecretCodeSpan,
  hasSecretMarker,
  redactSecretsForCopy,
  segmentSecrets,
  toRenderPieces,
} from "@/lib/secret-markers";

const b64 = (input: string) => Buffer.from(input, "utf8").toString("base64");

describe("hasSecretMarker", () => {
  it("false untuk teks polos", () => {
    expect(hasSecretMarker("halo dunia\nbaris kedua")).toBe(false);
  });

  it("false untuk code fence biasa", () => {
    expect(hasSecretMarker("```ts\nconst x = 1;\n```")).toBe(false);
  });

  it("true untuk fence secret", () => {
    expect(hasSecretMarker("```secret\nAPI_KEY=abc\n```")).toBe(true);
  });

  it("true untuk inline %%nilai%%", () => {
    expect(hasSecretMarker("token: %%sk-123%% selesai")).toBe(true);
  });
});

describe("segmentSecrets", () => {
  it("teks polos → satu segmen text", () => {
    expect(segmentSecrets("halo")).toEqual([{ kind: "text", text: "halo" }]);
  });

  it("fence secret tertutup → segmen secret lengkap + teks sekitarnya", () => {
    const segs = segmentSecrets("sebelum\n```secret\nPASSWORD=xyz\n```\nsesudah");
    expect(segs).toHaveLength(3);
    expect(segs[0]).toEqual({ kind: "text", text: "sebelum\n" });
    expect(segs[1]).toEqual({ kind: "secret", inline: false, value: "PASSWORD=xyz", complete: true });
    expect(segs[2]).toEqual({ kind: "text", text: "sesudah" });
  });

  it("NO-FLASH: fence secret belum tertutup tetap secret (complete:false), konten tidak pernah jadi text", () => {
    const segs = segmentSecrets("proses:\n```secret\nPASSWORD=xyz");
    expect(segs[0]).toEqual({ kind: "text", text: "proses:\n" });
    expect(segs[1]).toEqual({ kind: "secret", inline: false, value: "PASSWORD=xyz", complete: false });
    const plain = segs.filter((s) => s.kind === "text").map((s) => (s as { text: string }).text).join("");
    expect(plain).not.toContain("PASSWORD=xyz");
  });

  it("inline %%..%% lengkap → secret inline", () => {
    expect(segmentSecrets("a %%sk-9%% b")).toEqual([
      { kind: "text", text: "a " },
      { kind: "secret", inline: true, value: "sk-9", complete: true },
      { kind: "text", text: " b" },
    ]);
  });

  it("fence biasa tidak tertelan sebagai secret", () => {
    const segs = segmentSecrets("```ts\nconst x = 1;\n```");
    expect(segs).toEqual([{ kind: "text", text: "```ts\nconst x = 1;\n```" }]);
  });

  it("URL di dalam fence secret milik segmen secret (tidak jadi text)", () => {
    const segs = segmentSecrets("```secret\nhttps://example.com/key\n```");
    expect(segs).toEqual([{ kind: "secret", inline: false, value: "https://example.com/key", complete: true }]);
  });

  it("inline %%..%% di dalam fence biasa tidak dianggap secret", () => {
    const segs = segmentSecrets("```\n%%bukan-secret%%\n```");
    expect(segs).toEqual([{ kind: "text", text: "```\n%%bukan-secret%%\n```" }]);
  });
});

describe("toRenderPieces", () => {
  it("tanpa marker → satu piece markdown (fast path)", () => {
    expect(toRenderPieces("teks biasa")).toEqual([{ kind: "markdown", text: "teks biasa" }]);
  });

  it("fence secret → piece secret-block di antara markdown", () => {
    const pieces = toRenderPieces("a\n```secret\nK=1\n```\nb");
    expect(pieces).toEqual([
      { kind: "markdown", text: "a\n" },
      { kind: "secret-block", value: "K=1", complete: true },
      { kind: "markdown", text: "b" },
    ]);
  });

  it("inline lengkap → code span terenkode s3c:<base64>", () => {
    const pieces = toRenderPieces("x %%abc%% y");
    expect(pieces).toEqual([{ kind: "markdown", text: `x \`s3c:${b64("abc")}\` y` }]);
  });

  it("inline pending (%%..%% belum ditutup) → s3cp: dan tidak pernah plaintext", () => {
    const pieces = toRenderPieces("x %%ab");
    const md = (pieces[0] as { kind: string; text: string }).text;
    expect(md).toContain("s3cp:");
    expect(md).not.toContain("%%ab");
  });

  it("secret-block pending saat fence belum tertutup (no-flash streaming)", () => {
    const pieces = toRenderPieces("```secret\nK=1");
    expect(pieces[0]).toEqual({ kind: "secret-block", value: "K=1", complete: false });
  });
});

describe("decodeSecretCodeSpan", () => {
  it("roundtrip s3c:<b64> → value + complete", () => {
    expect(decodeSecretCodeSpan(`s3c:${b64("rahasia-å")}`)).toEqual({ value: "rahasia-å", complete: true });
  });

  it("s3cp:<b64> → complete:false", () => {
    expect(decodeSecretCodeSpan(`s3cp:${b64("ra")}`)).toEqual({ value: "ra", complete: false });
  });

  it("code span biasa → null", () => {
    expect(decodeSecretCodeSpan("const x = 1")).toBeNull();
    expect(decodeSecretCodeSpan("s3c:!!!bukanb64!!!")).toBeNull();
  });
});

describe("redactSecretsForCopy", () => {
  it("tanpa marker → teks utuh", () => {
    expect(redactSecretsForCopy("kopides")).toBe("kopides");
  });

  it("secret dibuang dari hasil copy (block + inline)", () => {
    const out = redactSecretsForCopy("a\n```secret\nK=1\n```\nb %%t%% c");
    expect(out).not.toContain("K=1");
    expect(out).not.toContain("%%t%%");
    expect(out).toContain("[disembunyikan — buka kartu untuk menyalin]");
    expect(out).toContain("[teredaksi]");
  });

  it("pending mendapat ellipsis", () => {
    const out = redactSecretsForCopy("```secret\nK=1");
    expect(out).toBe("[disembunyikan — buka kartu untuk menyalin]…");
  });
});
