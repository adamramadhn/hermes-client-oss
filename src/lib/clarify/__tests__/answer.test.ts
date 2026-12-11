import { describe, expect, it } from "vitest";
import { decodeClarifyAnswer, encodeClarifyAnswer, splitRecommended } from "@/lib/clarify/answer";

describe("clarify answer wire format", () => {
  it("single select sends the raw choice; skip is empty", () => {
    expect(encodeClarifyAnswer(["Opsi A (Recommended)"], false)).toBe("Opsi A (Recommended)");
    expect(encodeClarifyAnswer([], false)).toBe("");
  });
  it("multi select sends a JSON array (decoded by clarify_tool._clean_answer)", () => {
    expect(encodeClarifyAnswer(["a", " b ", ""], true)).toBe('["a","b"]');
    expect(encodeClarifyAnswer([], true)).toBe("");
    expect(JSON.parse(encodeClarifyAnswer(["x, y", "z"], true))).toEqual(["x, y", "z"]);
  });
  it("decodes for display", () => {
    expect(decodeClarifyAnswer('["a","b (Recommended)"]')).toEqual(["a", "b"]);
    expect(decodeClarifyAnswer("jawaban bebas")).toEqual(["jawaban bebas"]);
    expect(decodeClarifyAnswer("[bukan json")).toEqual(["[bukan json"]);
    expect(decodeClarifyAnswer("  ")).toEqual([]);
  });
  it("splits the Recommended suffix", () => {
    expect(splitRecommended("Pakai Postgres (Recommended)")).toEqual({ label: "Pakai Postgres", recommended: true });
    expect(splitRecommended("SQLite")).toEqual({ label: "SQLite", recommended: false });
  });
});
