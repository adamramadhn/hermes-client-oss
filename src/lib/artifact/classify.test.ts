import { describe, expect, it } from "vitest";

import {
  ARTIFACT_IMAGE_EXTENSIONS,
  artifactCodeLang,
  classifyArtifactPath,
} from "@/lib/artifact/classify";

describe("classifyArtifactPath", () => {
  it("teks/kode dikenali sebagai text", () => {
    expect(classifyArtifactPath("/root/report.md")).toMatchObject({
      ok: true,
      kind: "text",
    });
    expect(classifyArtifactPath("/opt/hermes-client/src/index.tsx")).toMatchObject({
      ok: true,
      kind: "text",
    });
    expect(classifyArtifactPath("/var/log/app.log")).toMatchObject({
      ok: true,
      kind: "text",
    });
  });

  it("gambar dikenali sebagai image dengan mime dari map ekstensi", () => {
    expect(classifyArtifactPath("/root/proyek-contoh.png")).toMatchObject({
      ok: true,
      kind: "image",
      mime: "image/png",
    });
    expect(classifyArtifactPath("/tmp/diagram.SVG")).toMatchObject({
      ok: true,
      kind: "image",
      mime: ARTIFACT_IMAGE_EXTENSIONS[".svg"],
    });
  });

  it("html dikenali sebagai html", () => {
    expect(classifyArtifactPath("/root/proyek-contoh-demo.html")).toMatchObject({
      ok: true,
      kind: "html",
      mime: "text/html",
    });
  });

  it("path di denylist ditolak (403 Path dilarang)", () => {
    for (const p of [
      "/root/.hermes/vault/pwa-secrets/api-key",
      "/root/project/.env",
      "/opt/app/.env.local",
      "/root/session-token.json",
      "/root/.hermes/pwa-push-subs.json",
      "/root/.hermes/pwa-t3-links.json",
    ]) {
      expect(classifyArtifactPath(p)).toEqual({
        ok: false,
        reason: "Path dilarang",
        status: 403,
      });
    }
  });

  it("path relatif/kosong/null-byte ditolak (400)", () => {
    for (const p of ["", "foo/bar.md", "./report.md", "C:\\temp\\a.png", "/root/a\0.png"]) {
      const result = classifyArtifactPath(p);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.status).toBe(400);
    }
  });

  it("ekstensi tidak dikenal → kandidat biner (415), route yang sniff byte", () => {
    expect(classifyArtifactPath("/root/data.dat")).toEqual({
      ok: false,
      reason: "File biner tidak bisa dipreview",
      status: 415,
    });
    expect(classifyArtifactPath("/root/archive.tar.gz")).toMatchObject({ ok: false, status: 415 });
  });

  it("artifactCodeLang: ekstensi tanpa titik + alias", () => {
    expect(artifactCodeLang("a.tsx")).toBe("tsx");
    expect(artifactCodeLang("b.yml")).toBe("yaml");
    expect(artifactCodeLang("c.htm")).toBe("html");
    expect(artifactCodeLang("Makefile")).toBe("text");
  });
});
