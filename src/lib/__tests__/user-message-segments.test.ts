import { describe, expect, it } from "vitest";

import { parseUserMessage } from "@/lib/user-message-segments";

describe("parseUserMessage — plain text", () => {
  it("returns a single text segment for text without anything special", () => {
    expect(parseUserMessage("halo dunia")).toEqual([{ kind: "text", text: "halo dunia" }]);
  });

  it("keeps headings/bold/list markers as plain text (no markdown)", () => {
    expect(parseUserMessage("# Judul\n**tebal** - list")).toEqual([
      { kind: "text", text: "# Judul\n**tebal** - list" },
    ]);
  });

  it("returns [] for empty input", () => {
    expect(parseUserMessage("")).toEqual([]);
  });
});

describe("parseUserMessage — URL auto-link", () => {
  it("links a single bare URL", () => {
    expect(parseUserMessage("https://example.com")).toEqual([
      { kind: "link", text: "https://example.com", url: "https://example.com" },
    ]);
  });

  it("links a URL in the middle of text", () => {
    expect(parseUserMessage("cek https://example.com/a?b=1 ya")).toEqual([
      { kind: "text", text: "cek " },
      { kind: "link", text: "https://example.com/a?b=1", url: "https://example.com/a?b=1" },
      { kind: "text", text: " ya" },
    ]);
  });

  it("only linkifies http/https, not bare domains or other schemes", () => {
    expect(parseUserMessage("lihat example.com atau ftp://x.dev")).toEqual([
      { kind: "text", text: "lihat example.com atau ftp://x.dev" },
    ]);
  });

  it("strips trailing sentence punctuation from the link", () => {
    expect(parseUserMessage("buka https://example.com/docs.")).toEqual([
      { kind: "text", text: "buka " },
      { kind: "link", text: "https://example.com/docs", url: "https://example.com/docs" },
      { kind: "text", text: "." },
    ]);
  });

  it("keeps balanced parentheses inside a URL", () => {
    expect(parseUserMessage("https://id.wikipedia.org/wiki/Foo_(bar)")).toEqual([
      {
        kind: "link",
        text: "https://id.wikipedia.org/wiki/Foo_(bar)",
        url: "https://id.wikipedia.org/wiki/Foo_(bar)",
      },
    ]);
  });

  it("drops an unbalanced closing paren", () => {
    const segments = parseUserMessage("(lihat https://example.com/a)");
    const link = segments.find((s) => s.kind === "link");
    expect(link).toEqual({ kind: "link", text: "https://example.com/a", url: "https://example.com/a" });
  });
});

describe("parseUserMessage — fenced code blocks", () => {
  it("parses a fence with a language", () => {
    expect(parseUserMessage("```ts\nconst a = 1\n```")).toEqual([
      { kind: "code", code: "const a = 1", lang: "ts" },
    ]);
  });

  it("parses a fence without a language", () => {
    expect(parseUserMessage("```\nplain\nlines\n```")).toEqual([
      { kind: "code", code: "plain\nlines", lang: undefined },
    ]);
  });

  it("does NOT linkify URLs inside a fence, but does after it", () => {
    expect(
      parseUserMessage('```\nconst u = "https://in-fence.dev"\n```\nlihat https://after.dev')
    ).toEqual([
      { kind: "code", code: 'const u = "https://in-fence.dev"', lang: undefined },
      { kind: "text", text: "lihat " },
      { kind: "link", text: "https://after.dev", url: "https://after.dev" },
    ]);
  });

  it("renders an unclosed fence as literal text instead of swallowing it", () => {
    expect(parseUserMessage("```ts\nconst a = 1")).toEqual([
      { kind: "text", text: "```ts\nconst a = 1" },
    ]);
  });

  it("keeps parsing (and linkifying) after an unclosed fence", () => {
    expect(parseUserMessage("potongan:\n```js\nx = 1\nlalu https://after.dev")).toEqual([
      { kind: "text", text: "potongan:\n```js\nx = 1\nlalu " },
      { kind: "link", text: "https://after.dev", url: "https://after.dev" },
    ]);
  });

  it("does not open a fence in the middle of a line", () => {
    expect(parseUserMessage("jangan ``` di tengah kalimat")).toEqual([
      { kind: "text", text: "jangan ``` di tengah kalimat" },
    ]);
  });

  it("falls back to inline parsing for paired backtick runs mid-line", () => {
    // No fence mid-line; the inner `` `ini` `` becomes inline code and stray
    // backticks of the ``` runs stay literal text.
    expect(parseUserMessage("pakai ```ini``` sebaris")).toEqual([
      { kind: "text", text: "pakai ``" },
      { kind: "inline-code", code: "ini" },
      { kind: "text", text: "`` sebaris" },
    ]);
  });

  it("renders two consecutive fences as two code segments", () => {
    const segments = parseUserMessage("```js\na()\n```\n```py\nb()\n```");
    expect(segments).toEqual([
      { kind: "code", code: "a()", lang: "js" },
      { kind: "code", code: "b()", lang: "py" },
    ]);
  });
});

describe("parseUserMessage — inline code", () => {
  it("splits text around single-backtick spans", () => {
    expect(parseUserMessage("jalankan `npm i` dulu ya")).toEqual([
      { kind: "text", text: "jalankan " },
      { kind: "inline-code", code: "npm i" },
      { kind: "text", text: " dulu ya" },
    ]);
  });

  it("does not linkify a URL inside inline code", () => {
    expect(parseUserMessage("`https://in-code.dev` selesai")).toEqual([
      { kind: "inline-code", code: "https://in-code.dev" },
      { kind: "text", text: " selesai" },
    ]);
  });

  it("leaves a lone unterminated backtick as text", () => {
    expect(parseUserMessage("ini `gagal")).toEqual([{ kind: "text", text: "ini `gagal" }]);
  });
});

describe("parseUserMessage — mixed content", () => {
  it("handles text + fence + inline code + link in one message", () => {
    expect(
      parseUserMessage("cek `cfg` dulu:\n```json\n{\"url\": \"https://inside.dev\"}\n```\nlalu https://outside.dev/path.")
    ).toEqual([
      { kind: "text", text: "cek " },
      { kind: "inline-code", code: "cfg" },
      { kind: "text", text: " dulu:\n" },
      { kind: "code", code: '{"url": "https://inside.dev"}', lang: "json" },
      { kind: "text", text: "lalu " },
      { kind: "link", text: "https://outside.dev/path", url: "https://outside.dev/path" },
      { kind: "text", text: "." },
    ]);
  });

  it("never emits empty text segments between adjacent specials", () => {
    const segments = parseUserMessage("`a``b` https://x.dev");
    expect(segments.every((s) => s.kind !== "text" || s.text.length > 0)).toBe(true);
  });
});
