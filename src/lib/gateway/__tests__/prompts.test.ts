import { describe, expect, it } from "vitest";
import {
  addApproval,
  addClarify,
  markBusy,
  parkedClarifies,
  resolvePrompt,
  settleApproval,
  settleClarify,
  visibleQueued,
  type ApprovalPrompt,
  type ClarifyPrompt,
} from "@/lib/gateway/prompts";

const req = (id: string) => ({ prompt_id: id, execution_generation: 1 });

describe("approvals", () => {
  it("dedupes by prompt id", () => {
    const a = addApproval([], req("p1"));
    expect(addApproval(a, req("p1"))).toBe(a);
    expect(addApproval(a, req("p2"))).toHaveLength(2);
    expect(a[0]).toMatchObject({ decision: null, busy: false, error: null });
  });
  it("remote settle closes only pending ones", () => {
    let a: ApprovalPrompt[] = addApproval(addApproval([], req("p1")), req("p2"));
    a = resolvePrompt(a, "p2", { ok: true }, { decision: "once" });
    a = settleApproval(a, "p1");
    a = settleApproval(a, "p2");
    expect(a.map((p) => p.decision)).toEqual(["settled", "once"]);
  });
  it("busy then failure keeps it pending with error", () => {
    let a = markBusy(addApproval([], req("p1")), "p1");
    expect(a[0]).toMatchObject({ busy: true, error: null });
    a = resolvePrompt(a, "p1", { ok: false, reason: "stale" }, { decision: "deny" });
    expect(a[0]).toMatchObject({ busy: false, error: "stale", decision: null });
  });
});

describe("clarify", () => {
  it("settle marks answered empty only when unanswered", () => {
    let c: ClarifyPrompt[] = addClarify([], req("c1"));
    c = resolvePrompt(c, "c1", { ok: true }, { answered: "yes" });
    expect(settleClarify(c, "c1")[0].answered).toBe("yes");
    expect(settleClarify(addClarify([], req("c2")), "c2")[0].answered).toBe("");
  });
});

describe("visibleQueued", () => {
  it("keeps queued (default) and steering rows", () => {
    const rows = [
      { admission_id: "a" },
      { admission_id: "b", status: "queued" },
      { admission_id: "c", status: "running" },
      { admission_id: "d", status: "running", steering: true },
    ];
    expect(visibleQueued(rows).map((r) => r.admission_id)).toEqual(["a", "b", "d"]);
  });
});

describe("parked clarify replay (session.resume prompts)", () => {
  it("keeps clarify prompts with a usable id + generation, drops approvals and junk", () => {
    const out = parkedClarifies([
      { kind: "approval", prompt_id: "a1", execution_generation: 3, command: "rm", choices: ["once"] },
      { kind: "clarify", prompt_id: "c1", execution_generation: 3, question: "Lanjut?", choices: ["ya", 2, "tidak"], multi_select: false },
      { kind: "clarify", prompt_id: "c2", execution_generation: 3, question: "Fitur?", choices: ["a", "b"], multi_select: true, timeout_s: 120 },
      { kind: "clarify", prompt_id: "", execution_generation: 3 },
      { kind: "clarify", prompt_id: "c3" },
      null,
      "x",
    ]);
    expect(out).toEqual([
      { kind: "clarify", prompt_id: "c1", execution_generation: 3, question: "Lanjut?", choices: ["ya", "tidak"], multi_select: false, timeout_s: undefined },
      { kind: "clarify", prompt_id: "c2", execution_generation: 3, question: "Fitur?", choices: ["a", "b"], multi_select: true, timeout_s: 120 },
    ]);
    expect(parkedClarifies(undefined)).toEqual([]);
  });
  it("a replayed clarify merges once with the live event", () => {
    const [parked] = parkedClarifies([{ kind: "clarify", prompt_id: "c1", execution_generation: 1, question: "q" }]);
    const once = addClarify([], parked);
    expect(addClarify(once, { prompt_id: "c1", execution_generation: 1 })).toBe(once);
  });
});

/* ---- parked approvals (cold load: push → open → card) ---- */

import {
  mergeParkedApprovals,
  parkedApprovals,
  replayedApprovals,
  settleMissingApprovals,
  settleMissingClarifies,
} from "@/lib/gateway/prompts";

// Shapes captured from the live gateway (repro 30-11-2026, session uji).
const LIVE_REPLAY = {
  approvals: [
    {
      request_id: "1800fbbd",
      command: "python3 -c \"print(1)\"",
      description: "script execution via -e/-c flag",
      choices: ["once", "deny", "session", "always"],
      allow_permanent: true,
    },
  ],
};
const LIVE_SNAPSHOT_PROMPTS = [
  {
    kind: "approval",
    prompt_id: "1800fbbd",
    execution_generation: 2,
    command: "python3 -c \"print(1)\"",
    description: "script execution via -e/-c flag",
    choices: ["once", "deny", "session", "always"],
    timeout_s: 300,
  },
  { kind: "clarify", prompt_id: "c1", execution_generation: 2, question: "Lanjut?" },
];

describe("parked approvals", () => {
  it("reads approvals (with generation) from the resume snapshot, skipping clarifies", () => {
    expect(parkedApprovals(LIVE_SNAPSHOT_PROMPTS)).toEqual([
      {
        kind: "approval",
        prompt_id: "1800fbbd",
        execution_generation: 2,
        command: "python3 -c \"print(1)\"",
        description: "script execution via -e/-c flag",
        choices: ["once", "deny", "session", "always"],
        timeout_s: 300,
      },
    ]);
    expect(parkedApprovals(null)).toEqual([]);
    expect(parkedApprovals([{ kind: "approval", prompt_id: "x" }])).toEqual([]); // no generation
  });

  it("maps the live approval.pending shape (request_id, no generation) with the snapshot generation", () => {
    const out = replayedApprovals(LIVE_REPLAY, 2);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ prompt_id: "1800fbbd", execution_generation: 2, command: "python3 -c \"print(1)\"" });
    // Without any generation the row cannot be answered → dropped (this was the bug: every row lacked prompt_id).
    expect(replayedApprovals(LIVE_REPLAY, null)).toEqual([]);
  });

  it("keeps an explicit prompt_id / generation when the row has them", () => {
    expect(replayedApprovals({ approvals: [{ prompt_id: "p", execution_generation: 7 }] }, 2)[0]).toMatchObject({
      prompt_id: "p",
      execution_generation: 7,
    });
  });

  it("merges snapshot first, replay-only rows after, deduped by id", () => {
    const merged = mergeParkedApprovals(parkedApprovals(LIVE_SNAPSHOT_PROMPTS), [
      ...replayedApprovals(LIVE_REPLAY, 9),
      { prompt_id: "other", execution_generation: 2 },
    ]);
    expect(merged.map((a) => [a.prompt_id, a.execution_generation])).toEqual([
      ["1800fbbd", 2],
      ["other", 2],
    ]);
  });
});

describe("reconnect reconcile", () => {
  const pending = (id: string): ApprovalPrompt => ({ ...req(id), decision: null, busy: false, error: null });
  const ask = (id: string): ClarifyPrompt => ({ ...req(id), answered: null, busy: false, error: null });

  it("closes pending cards no longer parked (timeout / other client), keeps parked + busy ones", () => {
    const prev = [pending("gone"), pending("kept"), { ...pending("busy"), busy: true }];
    const next = settleMissingApprovals(prev, new Set(["kept"]));
    expect(next.map((p) => p.decision)).toEqual(["settled", null, null]);
    expect(settleMissingApprovals(next, new Set(["kept"]))).toBe(next);
  });

  it("only touches cards that existed before the read started", () => {
    const prev = [pending("old"), pending("arrived-mid-read")];
    const next = settleMissingApprovals(prev, new Set(), new Set(["old"]));
    expect(next.map((p) => p.decision)).toEqual(["settled", null]);
  });

  it("closes stale clarifies the same way", () => {
    const next = settleMissingClarifies([ask("c-gone"), ask("c-kept")], new Set(["c-kept"]));
    expect(next.map((p) => p.answered)).toEqual(["", null]);
  });
});
