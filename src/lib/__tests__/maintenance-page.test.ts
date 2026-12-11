import { describe, expect, it } from "vitest";

import {
  MAINTENANCE_PATH,
  SAFE_RETURN_PATH_SRC,
  renderMaintenanceHtml,
} from "@/lib/pwa/maintenance-page";

// The exact source the inline page script runs.
const safeReturnPath = new Function(`${SAFE_RETURN_PATH_SRC}; return safeReturnPath;`)() as (
  raw: unknown,
) => string;

describe("safeReturnPath", () => {
  it("keeps same-origin app paths with query/hash", () => {
    expect(safeReturnPath("/s/abc123")).toBe("/s/abc123");
    expect(safeReturnPath("/s/abc?x=1#m-9")).toBe("/s/abc?x=1#m-9");
    expect(safeReturnPath("/")).toBe("/");
  });
  it("rejects anything that could leave the origin", () => {
    for (const bad of ["//evil.com/x", "/\\evil.com", "https://evil.com", "javascript:alert(1)", "s/abc", "", null, 42, "/a\nb"]) {
      expect(safeReturnPath(bad)).toBe("/");
    }
    expect(safeReturnPath(`/${"a".repeat(3000)}`)).toBe("/");
  });
  it("never loops back to the maintenance page itself", () => {
    expect(safeReturnPath(MAINTENANCE_PATH)).toBe("/");
    expect(safeReturnPath(`${MAINTENANCE_PATH}?from=/s/x`)).toBe("/");
    expect(safeReturnPath(`${MAINTENANCE_PATH}/x`)).toBe("/");
    expect(safeReturnPath("/maintenance-notes")).toBe("/maintenance-notes");
  });
});

describe("renderMaintenanceHtml", () => {
  const html = renderMaintenanceHtml();

  it("is fully self-contained (no external scripts, styles, images or fonts)", () => {
    expect(html).not.toMatch(/<script[^>]+src=/i);
    expect(html).not.toMatch(/<link\b/i);
    expect(html).not.toMatch(/<img\b|url\(/i);
    expect(html).not.toMatch(/\/api\//);
    expect(html).not.toMatch(/<canvas\b/i);
  });

  it("carries the Indonesian copy, retry button and inline mascot", () => {
    expect(html).toContain('lang="id"');
    expect(html).toContain("Server sedang bermasalah");
    expect(html).toContain("Hermes tidak bisa dijangkau sebentar");
    expect(html).toContain(">Coba lagi</a>");
    expect(html).toMatch(/<svg class="cat"[^>]*aria-hidden="true">/);
    expect((html.match(/<rect /g) ?? []).length).toBeGreaterThan(40);
  });

  it("ships a syntactically valid inline script", () => {
    const script = html.match(/<script>([\s\S]*)<\/script>/)?.[1] ?? "";
    expect(script).toContain("function safeReturnPath");
    expect(() => new Function(script)).not.toThrow();
  });
});
