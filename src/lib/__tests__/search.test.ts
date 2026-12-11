import { describe, expect, it } from "vitest";
import { splitSnippet, toSearchHits } from "@/lib/search";

describe("toSearchHits", () => {
  it("one hit per session, prefers user/assistant over tool, caps", () => {
    const hits = toSearchHits([
      { session_id: "a", title: "A", role: "tool", snippet: '{\\"x\\":\\n 1}' },
      { session_id: "a", role: "assistant", snippet: "real >>>hit<<<" },
      { session_id: "b", role: "tool", snippet: "t" },
      { id: "c", role: "user", snippet: "u" },
      { role: "user", snippet: "no id" },
    ]);
    expect(hits.map((h) => h.sessionId)).toEqual(["a", "b", "c"]);
    expect(hits[0]).toMatchObject({ role: "assistant", snippet: "real >>>hit<<<", title: "Untitled session" });
    expect(toSearchHits([{ session_id: "z", role: "tool", snippet: '{\\"x\\":\\n 1}' }])[0].snippet).toBe('{"x": 1}');
    const many = Array.from({ length: 20 }, (_, i) => ({ session_id: `s${i}` }));
    expect(toSearchHits(many)).toHaveLength(8);
  });
});

describe("splitSnippet", () => {
  it("marks highlighted spans", () => {
    expect(splitSnippet("cp >>>deploy<<</x >>>deploy<<<")).toEqual([
      { text: "cp ", hit: false },
      { text: "deploy", hit: true },
      { text: "/x ", hit: false },
      { text: "deploy", hit: true },
    ]);
    expect(splitSnippet("plain")).toEqual([{ text: "plain", hit: false }]);
  });
});
