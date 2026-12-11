import { describe, expect, it } from "vitest";
import { ATTACHMENT_ACCEPT, dragHasFiles, splitAcceptedFiles } from "@/lib/attachment-accept";

const f = (name: string, type: string) => ({ name, type });

describe("splitAcceptedFiles", () => {
  it("keeps the four image types and rejects the rest", () => {
    const { accepted, rejected } = splitAcceptedFiles([
      f("a.png", "image/png"),
      f("b.jpg", "image/jpeg"),
      f("c.gif", "image/gif"),
      f("d.webp", "image/webp"),
      f("e.pdf", "application/pdf"),
      f("f.svg", "image/svg+xml"),
      f("g.heic", "image/heic"),
    ]);
    expect(accepted.map((x) => x.name)).toEqual(["a.png", "b.jpg", "c.gif", "d.webp"]);
    expect(rejected.map((x) => x.name)).toEqual(["e.pdf", "f.svg", "g.heic"]);
  });

  it("falls back to the extension when type is empty", () => {
    const { accepted, rejected } = splitAcceptedFiles([f("shot.JPEG", ""), f("notes.txt", "")]);
    expect(accepted.map((x) => x.name)).toEqual(["shot.JPEG"]);
    expect(rejected.map((x) => x.name)).toEqual(["notes.txt"]);
  });

  it("supports wildcard and extension rules", () => {
    const { accepted } = splitAcceptedFiles([f("a.bin", "image/heic"), f("b.md", "")], "image/*,.md");
    expect(accepted).toHaveLength(2);
  });

  it("uses the composer accept list by default", () => {
    expect(ATTACHMENT_ACCEPT).toBe("image/png,image/jpeg,image/gif,image/webp");
  });
});

describe("dragHasFiles", () => {
  it("only true for OS file drags", () => {
    expect(dragHasFiles(["Files", "application/x-moz-file"])).toBe(true);
    expect(dragHasFiles(["text/plain", "text/uri-list"])).toBe(false);
    expect(dragHasFiles(null)).toBe(false);
  });
});
