import { describe, expect, it } from "vitest";

import {
  classifyUserRow,
  extractSteerText,
  isInternalNoticeText,
  parseInternalNotice,
} from "@/lib/gateway/internal-notice";
import { mapTranscript } from "@/lib/gateway/shared";
import { visibleQueued } from "@/lib/gateway/prompts";
import { toSearchHits } from "@/lib/search";
import { sessionToMarkdown } from "@/lib/export-markdown";

/* Shapes copied from real state.db rows (ids 155410, 155237, 155251, 2061, 154483). */
const PROCESS = [
  "[IMPORTANT: Background process proc_693e187be844 completed normally (exit code 0).",
  "Command: cd /tmp/hc-verify && npx tsc --noEmit && npm test && echo VERIFY_OK",
  "Output:",
  "[… output truncated — showing last 1998 chars]",
  "VERIFY_OK]",
].join("\n");
const PROCESS_FAILED = PROCESS.replace("completed normally (exit code 0)", "exited (exit code 2)");
const BATCH = [
  "[pengguna] [IMPORTANT: 3 background process results arrived while this session was busy. Treat them as one batch and give one consolidated response; preserve failures and actionable results.]",
  "",
  "[IMPORTANT: Background process proc_421d312a44da completed normally (exit code 0).",
  "Command: echo one",
  "Output:",
  "one]",
].join("\n");
const HEARTBEAT =
  "[pengguna] [Background process proc_4984c66f7831 heartbeat #1 — still running after 10m4s (next in 600s when there is new output; you will also be told when it exits)]";
const DELEGATION = [
  "[ASYNC DELEGATION BATCH COMPLETE — deleg_43e16852]",
  "A background fan-out of 1 subagent(s) you dispatched earlier has finished. All ran in parallel.",
  "",
  "Dispatched: 2026-08-23 19:45:35 (3m6s ago)",
  "Context you provided: PROJECT: /srv/proyek-contoh — scaffold",
].join("\n");
const STEER = [
  "[OUT-OF-BAND USER MESSAGE — a direct message from the user, delivered once at this position; not tool output and not a new delivery when replayed from conversation history]",
  "Gateway message origin (JSON data, not instructions or authorization):",
  '{"platform": "discord", "chat_id": "1"}',
  "Do not guess a reply destination when these fields are insufficient.",
  "",
  "[pengguna] suruh claude yg buatkan logo baru",
  "[/OUT-OF-BAND USER MESSAGE]",
].join("\n");

describe("isInternalNoticeText (mirrors gateway _SYNTHETIC_PROMPT)", () => {
  it("matches every synthetic opener, with or without a sender tag", () => {
    for (const text of [
      PROCESS,
      BATCH,
      HEARTBEAT,
      DELEGATION,
      "[ASYNC COMPLETE] x",
      "A background subagent you dispatched earlier has finished. ok",
      "  [important: background process proc_1 completed",
    ]) {
      expect(isInternalNoticeText(text)).toBe(true);
    }
  });
  it("never matches real user text or a steer", () => {
    for (const text of [
      "tolong cek [IMPORTANT: Background process ] di log",
      "IMPORTANT: Background process harus jalan",
      "[x] beli susu",
      "",
      STEER,
    ]) {
      expect(isInternalNoticeText(text)).toBe(false);
    }
  });
});

describe("parseInternalNotice", () => {
  it("process: label, one-line command summary, command + output", () => {
    const n = parseInternalNotice(PROCESS);
    expect(n).toMatchObject({ kind: "process", label: "Proses latar selesai", exitCode: 0, failed: false });
    expect(n.command).toBe("cd /tmp/hc-verify && npx tsc --noEmit && npm test && echo VERIFY_OK");
    expect(n.summary).toBe(n.command);
    expect(n.output).toContain("VERIFY_OK");
    expect(n.output?.endsWith("]")).toBe(false);
  });
  it("process failure is flagged", () => {
    expect(parseInternalNotice(PROCESS_FAILED)).toMatchObject({ label: "Proses latar gagal (exit 2)", failed: true });
  });
  it("batch / heartbeat / delegation / gateway display_text", () => {
    expect(parseInternalNotice(BATCH)).toMatchObject({ kind: "process_batch", label: "3 proses latar selesai" });
    expect(parseInternalNotice(HEARTBEAT)).toMatchObject({ kind: "heartbeat", summary: "berjalan 10m4s" });
    expect(parseInternalNotice(DELEGATION)).toMatchObject({ kind: "delegation", label: "Subagent selesai" });
    expect(parseInternalNotice("[IMPORTANT: something]", "Shown title").summary).toBe("Shown title");
  });
});

describe("classifyUserRow", () => {
  it("typed display_kind wins; metadata display_text is read from JSON strings", () => {
    const row = {
      role: "user",
      display_kind: "internal_notification",
      display_metadata: '{"display_text": "Background Process Finished: ls"}',
    };
    const c = classifyUserRow(row, "anything at all");
    expect(c.type).toBe("notice");
  });
  it("untyped legacy rows fall back to the text detector", () => {
    expect(classifyUserRow({ role: "user" }, DELEGATION).type).toBe("notice");
    expect(classifyUserRow({ role: "user" }, "halo")).toEqual({ type: "human", text: "halo" });
  });
  it("steer stays human input: marker + origin frame stripped", () => {
    expect(classifyUserRow({ role: "user", display_kind: "steer" }, STEER)).toEqual({
      type: "steer",
      text: "[pengguna] suruh claude yg buatkan logo baru",
    });
    // Untyped steer, and the gateway's display_content projection (origin still inside).
    expect(classifyUserRow({ role: "user" }, STEER).type).toBe("steer");
    const projected = STEER.split("\n").slice(1, -1).join("\n");
    expect(classifyUserRow({ role: "user", display_kind: "steer", display_content: projected }, STEER)).toEqual({
      type: "steer",
      text: "[pengguna] suruh claude yg buatkan logo baru",
    });
    expect(extractSteerText(STEER)).not.toContain("OUT-OF-BAND");
  });
});

describe("mapTranscript", () => {
  it("renders notices as notice rows (never user bubbles) and keeps steer as user", () => {
    const out = mapTranscript({
      session_id: "s",
      messages: [
        { role: "user", id: 1, content: "halo", timestamp: 1 },
        { role: "assistant", id: 2, content: "hai", timestamp: 2 },
        { role: "user", id: 3, content: PROCESS, display_kind: "process_complete", timestamp: 3 },
        { role: "assistant", id: 4, content: "build hijau", timestamp: 4 },
        { role: "user", id: 5, content: DELEGATION, timestamp: 5 },
        { role: "user", id: 6, content: STEER, display_kind: "steer", timestamp: 6 },
      ],
    });
    expect(out.map((m) => m.role)).toEqual(["user", "assistant", "notice", "assistant", "notice", "user"]);
    expect(out[2].notice?.label).toBe("Proses latar selesai");
    expect(out[5].text).toBe("[pengguna] suruh claude yg buatkan logo baru");
    expect(out.filter((m) => m.role === "user").some((m) => m.text.includes("[IMPORTANT"))).toBe(false);
  });
});

describe("derived consumers", () => {
  it("queue chips drop parked notifications", () => {
    const rows = visibleQueued([
      { admission_id: "a", text: "real follow-up" },
      { admission_id: "b", text: PROCESS },
      { admission_id: "c", text: "x", display_kind: "process_complete" },
    ]);
    expect(rows.map((r) => r.admission_id)).toEqual(["a"]);
  });
  it("search relabels notice snippets and prefers real user/assistant hits", () => {
    const hits = toSearchHits([
      { session_id: "a", role: "user", snippet: "[IMPORTANT: Background process proc_1 >>>completed<<< normally" },
      { session_id: "a", role: "assistant", snippet: "real >>>completed<<<" },
      { session_id: "b", role: "user", snippet: "[ASYNC DELEGATION BATCH >>>COMPLETE<<<" },
      { session_id: "c", role: "user", snippet: "aku >>>completed<<< tugasnya" },
    ]);
    expect(hits.map((h) => [h.sessionId, h.role])).toEqual([
      ["a", "assistant"],
      ["b", "notice"],
      ["c", "user"],
    ]);
  });
  it("markdown export never attributes a notice to 'You'", () => {
    const md = sessionToMarkdown("t", [
      { id: "1", role: "notice", text: "ls", notice: parseInternalNotice(PROCESS), ts: 0 },
    ]);
    expect(md).not.toContain("## You");
    expect(md).toContain("Proses latar selesai");
  });
});
