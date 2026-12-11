import { describe, expect, it } from "vitest";
import { DRAFT_MAX, loadDraft, saveDraft } from "@/lib/drafts";
import { markdownFilename, sessionToMarkdown } from "@/lib/export-markdown";
import { completeStep, finishTurn, newTurn, startStep } from "@/lib/turn-activity/model";

function memoryStore() {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  };
}

describe("drafts", () => {
  it("saves per session and clears blank / oversized", () => {
    const s = memoryStore();
    saveDraft("a", "halo", s);
    expect(loadDraft("a", s)).toBe("halo");
    expect(loadDraft("b", s)).toBe("");
    saveDraft("a", "   ", s);
    expect(s.map.size).toBe(0);
    saveDraft("a", "x".repeat(DRAFT_MAX + 1), s);
    expect(s.map.size).toBe(0);
  });
});

describe("sessionToMarkdown", () => {
  it("renders roles, quotes user text, summarizes activity", () => {
    let turn = startStep(newTurn("t", 0), "c", "terminal", { command: "ls" }, 0);
    turn = completeStep(turn, "c", { tool: "terminal", args: null, result: "", isError: false, at: 2000 });
    turn = finishTurn(turn, { at: 2000 });
    const md = sessionToMarkdown(
      "Deploy",
      [
        { id: "1", role: "user", text: "line1\n\nline2" },
        { id: "2", role: "assistant", text: "Done.", activity: turn },
        { id: "3", role: "assistant", text: "", status: "interrupted" },
        { id: "4", role: "system", text: "Session resumed" },
      ],
      0
    );
    expect(md.startsWith("# Deploy\n")).toBe(true);
    expect(md).toContain("> line1\n>\n> line2");
    expect(md).toContain("_1 step(s), 1 command(s), 0 file(s) in 2s_");
    expect(md).toContain("## Hermes (interrupted)");
    expect(md).toContain("_(no text)_");
    expect(md).toContain("_Session resumed_");
    expect(md.endsWith("\n")).toBe(true);
  });
  it("filename slug", () => {
    expect(markdownFilename("Fix: Login bug — café!")).toBe("fix-login-bug-cafe.md");
    expect(markdownFilename("!!!")).toBe("session.md");
  });
});
