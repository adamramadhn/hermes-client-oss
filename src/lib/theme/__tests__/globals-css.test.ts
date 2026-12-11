import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Guards globals.css against a comment that closes early (a star+slash inside
 * the prose, e.g. a Tailwind glob). The leftover prose then becomes part of
 * the next selector, the whole rule is invalid and the CSS parser silently
 * drops it — that is how `.pi-pixel { display: none }` vanished from the
 * built CSS and every AppIcon rendered twice with the pixel theme OFF.
 */
const CSS = readFileSync(
  fileURLToPath(new URL("../../../app/globals.css", import.meta.url)),
  "utf8",
);

/** CSS comments end at the FIRST star+slash — exactly like a real parser. */
const stripComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");

/** Every rule / at-rule prelude: the text between the previous `{ } ;` and a `{`. */
function preludes(css: string): string[] {
  const out: string[] = [];
  let start = 0;
  for (let i = 0; i < css.length; i++) {
    const ch = css[i];
    if (ch === "{") out.push(css.slice(start, i).trim());
    if (ch === "{" || ch === "}" || ch === ";") start = i + 1;
  }
  return out;
}

describe("globals.css", () => {
  const stripped = stripComments(CSS);

  it("has no comment prose leaking into a selector", () => {
    // Four bare words in a row (brackets/parens removed) is prose, never a selector.
    const prose = /(^|\s)[A-Za-z]+\s+[a-z]+\s+[a-z]+\s+[a-z]+(?=[\s.,;:*]|$)/;
    const leaked = preludes(stripped).filter(
      (p) => !p.startsWith("@") && prose.test(p.replace(/\[[^\]]*\]|\([^)]*\)/g, "")),
    );
    expect(leaked).toEqual([]);
  });

  it("keeps the AppIcon swap rules (OFF: lucide only, ON: pixel only)", () => {
    expect(stripped).toMatch(/(^|\})\s*\.pi-pixel\s*\{\s*display:\s*none;?\s*\}/);
    expect(stripped).toMatch(
      /(^|\})\s*:root\[data-theme="pixel"\] \.pi-lucide\s*\{\s*display:\s*none;?\s*\}/,
    );
    expect(stripped).toMatch(
      /(^|\})\s*:root\[data-theme="pixel"\] \.pi-pixel\s*\{\s*display:\s*block;?\s*\}/,
    );
  });
});

describe("globals.css — mode tampilan + latar 8-bit", () => {
  const stripped = stripComments(CSS);

  it("defines a Terang token set on html[data-mode=light]", () => {
    const light = stripped.match(/:root\[data-mode="light"\]\s*\{([^}]*)\}/);
    expect(light).not.toBeNull();
    for (const token of ["--canvas", "--surface-1", "--text-primary", "--text-secondary", "--text-tertiary", "--border", "--accent-ink"]) {
      expect(light![1]).toContain(`${token}:`);
    }
    // brand fill stays the mascot orange
    expect(light![1]).toMatch(/--accent-brand:\s*#ff7a1a/i);
  });

  it("keeps the dark set re-usable as a .scheme-dark subtree", () => {
    expect(stripped).toMatch(/(^|[};])\s*:root,\s*\.scheme-dark\s*\{/);
  });

  it("ships both canvas backgrounds without animation", () => {
    const chat = stripped.match(/\.latar-chat\s*\{([^}]*)\}/);
    const home = stripped.match(/\.latar-beranda\s*\{([^}]*)\}/);
    expect(chat).not.toBeNull();
    expect(home).not.toBeNull();
    for (const body of [chat![1], home![1]]) expect(body).not.toMatch(/animation|transition/);
  });
});
