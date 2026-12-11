import { describe, expect, it } from "vitest";
import { argLabel } from "@/lib/inspector/derive";
import {
  appendNote,
  clarifyQuestions,
  appendThought,
  applyTurnEvent,
  completeStep,
  countDiff,
  finishTurn,
  formatElapsed,
  hasActivity,
  historyAssistant,
  historyTool,
  newTurn,
  startStep,
  stripAnsi,
  summarize,
  type HistoryCalls,
  type ToolStep,
} from "@/lib/turn-activity/model";

const tool = (t: { entries: unknown[] }, i = 0) => t.entries[i] as ToolStep;

describe("helpers", () => {
  it("stripAnsi removes color codes", () => {
    expect(stripAnsi("\x1b[32mok\x1b[0m")).toBe("ok");
  });
  it("countDiff ignores file headers", () => {
    expect(countDiff("--- a/x\n+++ b/x\n@@\n+a\n+b\n-c\n d")).toEqual({ added: 2, removed: 1 });
  });
  it("formatElapsed", () => {
    expect(formatElapsed(undefined)).toBe("");
    expect(formatElapsed(-1)).toBe("");
    expect(formatElapsed(400)).toBe("0.4s");
    expect(formatElapsed(26_000)).toBe("26s");
    expect(formatElapsed(84_000)).toBe("1m 24s");
    expect(formatElapsed(3_780_000)).toBe("1h 3m");
  });
  it("hasActivity", () => {
    expect(hasActivity(null)).toBe(false);
    expect(hasActivity(newTurn("t", 0, false))).toBe(false);
    expect(hasActivity(newTurn("t", 0, true))).toBe(true);
  });
});

describe("steps", () => {
  it("startStep is idempotent per id", () => {
    let t = startStep(newTurn("t", 0), "c1", "terminal", { command: "ls" }, 0);
    t = startStep(t, "c1", "terminal", { command: "ls" }, 1);
    expect(t.entries).toHaveLength(1);
    expect(tool(t).status).toBe("running");
  });
  it("completeStep computes duration and status", () => {
    let t = startStep(newTurn("t", 0), "c1", "terminal", { command: "ls" }, 1000);
    t = completeStep(t, "c1", { tool: "terminal", args: null, result: "ok", isError: false, at: 3500 });
    expect(tool(t).status).toBe("ok");
    expect(tool(t).durationMs).toBe(2500);
  });
  it("completeStep without start synthesizes the step", () => {
    const t = completeStep(newTurn("t"), "x", { tool: "read_file", args: null, result: "", isError: true, at: 5 });
    expect(t.entries).toHaveLength(1);
    expect(tool(t).status).toBe("error");
  });
  it("thoughts merge, notes trim and skip empty", () => {
    let t = appendThought(newTurn("t"), "a");
    t = appendThought(t, "b");
    t = appendNote(t, "   ");
    t = appendNote(t, " hi ");
    expect(t.entries).toHaveLength(2);
    expect(t.entries[0]).toMatchObject({ type: "thought", text: "ab" });
    expect(t.entries[1]).toMatchObject({ type: "note", text: "hi" });
  });
});

describe("finishTurn", () => {
  it("settles running steps as error on interrupt", () => {
    let t = startStep(newTurn("t", 0), "c1", "terminal", { command: "sleep" }, 0);
    t = finishTurn(t, { at: 100, status: "interrupted" });
    expect(t.running).toBe(false);
    expect(tool(t).status).toBe("error");
    expect(tool(t).durationMs).toBe(100);
  });
  it("prepends final reasoning only when no live thoughts", () => {
    const a = finishTurn(newTurn("t", 0), { reasoning: "why" });
    expect(a.entries[0]).toMatchObject({ type: "thought", text: "why" });
    const b = finishTurn(appendThought(newTurn("t"), "live"), { reasoning: "why" });
    expect(b.entries).toHaveLength(1);
    expect(b.status).toBe("complete");
  });
});

describe("applyTurnEvent", () => {
  it("drops replayed frames by cursor", () => {
    const ev = { type: "reasoning.delta", payload: { text: "x" }, replay_epoch: "e1", seq: 1 };
    let t = applyTurnEvent(newTurn("t"), ev, 0);
    const same = applyTurnEvent(t, ev, 0);
    expect(same).toBe(t);
    t = applyTurnEvent(t, { ...ev, seq: 2 }, 0);
    expect(t.entries[0]).toMatchObject({ text: "xx" });
  });
  it("tool lifecycle via events", () => {
    let t = newTurn("t", 0);
    t = applyTurnEvent(t, { type: "tool.generating", payload: { name: "terminal" } }, 0);
    expect(t.hint).toBe("Writing terminal call");
    t = applyTurnEvent(t, { type: "tool.start", payload: { tool_id: "c1", name: "terminal", args: { command: "ls" } } }, 10);
    expect(t.hint).toBeUndefined();
    t = applyTurnEvent(t, { type: "tool.progress", payload: { tool_id: "c1", message: "run", percent: 49.6 } }, 20);
    expect(tool(t).progress).toBe("run 50%");
    t = applyTurnEvent(
      t,
      { type: "tool.complete", payload: { tool_id: "c1", name: "terminal", result: "ok", duration_s: 1.25 } },
      30
    );
    expect(tool(t)).toMatchObject({ status: "ok", durationMs: 1250, progress: undefined });
  });
  it("ignores tool events without id and unknown types", () => {
    const t = newTurn("t");
    expect(applyTurnEvent(t, { type: "tool.start", payload: {} }, 0)).toBe(t);
    expect(applyTurnEvent(t, { type: "nope" }, 0)).toBe(t);
  });
});

describe("history", () => {
  it("pairs tool rows with assistant calls", () => {
    const calls: HistoryCalls = new Map();
    let t = historyAssistant(
      newTurn("t", 0, false),
      { reasoning: "plan", tool_calls: [{ id: "c1", function: { name: "terminal", arguments: { command: "ls" } } }] },
      "checking",
      100,
      calls
    );
    t = historyTool(t, { tool_call_id: "c1" }, "file.txt", 300, calls);
    expect(t.approx).toBe(true);
    expect(t.entries.map((e) => e.type)).toEqual(["thought", "note", "tool"]);
    expect(tool(t, 2)).toMatchObject({ tool: "terminal", durationMs: 200, approx: true });
  });
});

describe("summarize", () => {
  it("counts steps, commands, failures, thoughts", () => {
    let t = appendThought(newTurn("t", 0), "hm");
    t = startStep(t, "a", "terminal", { command: "ls" }, 0);
    t = startStep(t, "b", "terminal", { command: "false" }, 0);
    t = completeStep(t, "b", { tool: "terminal", args: null, result: "", isError: true, at: 1 });
    const s = summarize(t);
    expect(s).toMatchObject({ steps: 2, commands: 2, failed: 1, running: 1, thoughts: 1 });
  });
});

describe("clarify", () => {
  const batch = {
    questions: [
      { question: "Pakai database apa?", choices: ["Postgres (Recommended)", "SQLite"] },
      { question: "Fitur mana?", choices: ["auth", "billing", "search"], multi_select: true },
    ],
  };
  it("reads the batch shape first, then the single question", () => {
    expect(clarifyQuestions(batch)).toEqual([
      { question: "Pakai database apa?", choices: ["Postgres (Recommended)", "SQLite"], multi: false },
      { question: "Fitur mana?", choices: ["auth", "billing", "search"], multi: true },
    ]);
    expect(clarifyQuestions({ question: "Lanjut?", choices: ["ya", "tidak"] })).toEqual([
      { question: "Lanjut?", choices: ["ya", "tidak"], multi: false },
    ]);
    // multi without choices is open-ended
    expect(clarifyQuestions({ question: "Nama?", multi_select: true })[0].multi).toBe(false);
    expect(clarifyQuestions({ foo: 1 })).toEqual([]);
  });
  it("step input/label are readable text, never a JSON blob", () => {
    const t = startStep(newTurn("t", 0), "c1", "clarify", batch, 0);
    const step = tool(t);
    expect(step.label).toBe("Pakai database apa? (+1)");
    expect(step.input).not.toContain("{");
    expect(step.input).toContain("1. Pakai database apa?");
    expect(step.input).toContain("Pilihan: Postgres (Recommended) · SQLite");
    expect(step.input).toContain("Pilihan (boleh lebih dari satu): auth · billing · search");
    expect(step.clarify).toHaveLength(2);
    expect(argLabel("clarify", { question: "Lanjut?" })).toBe("Lanjut?");
  });
  it("result fills answers (no JSON output)", () => {
    let t = startStep(newTurn("t", 0), "c1", "clarify", batch, 0);
    t = completeStep(t, "c1", {
      tool: "clarify",
      args: null,
      isError: false,
      at: 10,
      result: JSON.stringify({
        responses: [
          { question: "Pakai database apa?", status: "answered", user_response: "Postgres" },
          { question: "Fitur mana?", status: "answered", user_response: ["auth", "search"] },
        ],
        outcome: "answered",
      }),
    });
    const step = tool(t);
    expect(step.clarify?.map((q) => [q.status, q.answer])).toEqual([
      ["answered", ["Postgres"]],
      ["answered", ["auth", "search"]],
    ]);
    expect(step.output).toBeUndefined();
    expect(step.input).toContain("Jawaban: auth, search");
  });
});
