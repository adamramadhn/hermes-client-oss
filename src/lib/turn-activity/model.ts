/**
 * Turn activity — everything that happened inside ONE assistant turn
 * (reasoning, tool calls + results, file edits, subagent progress, interim
 * notes), grouped for the T3-style "Worked for 1m 24s" block.
 *
 * Pure and client-safe. Two producers share the same shape so a reloaded
 * session renders the same blocks the live stream built:
 *
 * - LIVE (`applyTurnEvent`), from the gateway's local-viewer event stream
 *   (verified by a live probe, see gateway/run_turn_progress.py +
 *   gateway/local_viewer_events.py):
 *     message.start {}                                   → turn begins
 *     agent.step {iteration}                             → (model call N)
 *     thinking.delta {text}                              → spinner text ("◉_◉ cogitating..." / "" clears)
 *     reasoning.delta {text}                             → real reasoning tokens (only when the
 *                                                          session's show_reasoning flag is on)
 *     tool.generating {name}                             → model is writing a call to `name`
 *     tool.start {tool_id,name,context,args,…}
 *     tool.progress {tool_id,name,progress,total,percent,message}
 *     tool.complete {…start, is_error, result(str), duration_s, inline_diff(ANSI), image_path}
 *     subagent.* {goal,task_index,subagent_id?,tool_name?,text?,status?,summary?,duration_seconds?}
 *     message.complete {text,status,reasoning,usage,persisted_turn}
 * - HISTORY (`historyAssistant` / `historyTool`), from transcript rows:
 *     assistant {content, tool_calls[{id,function:{name,arguments}}], reasoning_content|reasoning, timestamp}
 *     tool {tool_call_id, tool_name, content(result JSON), timestamp}
 */
import type { GatewayEvent } from "@/lib/gateway/types";
import { argLabel, asObject, failed, oneLine, str, strList } from "@/lib/inspector/derive";

export type StepStatus = "running" | "ok" | "error";
export type StepKind =
  | "command"
  | "edit"
  | "create"
  | "write"
  | "read"
  | "search"
  | "web"
  | "agent"
  | "tool";

export interface ToolStep {
  type: "tool";
  id: string;
  tool: string;
  kind: StepKind;
  /** One-line summary (command, file name, query…). */
  label: string;
  status: StepStatus;
  startedAt?: number;
  endedAt?: number;
  durationMs?: number;
  /** Timing estimated from persisted row timestamps. */
  approx?: boolean;
  /** Monospace input: the command, or pretty args. */
  input?: string;
  /** Monospace output (capped). */
  output?: string;
  /** ANSI-free unified diff when the tool produced one. */
  diff?: string;
  added?: number;
  removed?: number;
  /** Absolute paths this step touched (edits only). */
  files?: string[];
  exitCode?: number;
  /** Latest tool.progress line. */
  progress?: string;
  /** Subagent progress lines (delegate_task). */
  log?: string[];
  /** `clarify` only: the questions + choices (+ answers once settled), so the
   *  transcript reads "pertanyaan + pilihan" instead of a raw JSON blob. */
  clarify?: ClarifyQuestion[];
}

export interface ClarifyQuestion {
  question: string;
  choices: string[];
  multi: boolean;
  /** From the tool result: the user's pick(s) / typed answer. */
  answer?: string[];
  status?: "answered" | "skipped" | "unanswered";
}

export interface ThoughtStep {
  type: "thought";
  id: string;
  text: string;
  at?: number;
}

/** Assistant text written between tool calls ("Let me check the config first."). */
export interface NoteStep {
  type: "note";
  id: string;
  text: string;
  at?: number;
}

export type TurnEntry = ToolStep | ThoughtStep | NoteStep;

export interface TurnActivity {
  id: string;
  running: boolean;
  startedAt?: number;
  endedAt?: number;
  status?: "complete" | "error" | "interrupted";
  /** Timing derived from persisted rows rather than measured live. */
  approx?: boolean;
  /** History turn with no final reply (tail of a transcript, maybe still running). */
  partial?: boolean;
  /** Live spinner hint ("Thinking", "Writing terminal call"). */
  hint?: string;
  /** Replay cursor so a reconnect's catch-up never doubles reasoning text. */
  cursor?: { epoch: string; seq: number };
  entries: TurnEntry[];
}

export interface TurnSummary {
  steps: number;
  commands: number;
  files: number;
  added: number;
  removed: number;
  failed: number;
  thoughts: number;
  running: number;
}

/** Per-step output cap (keeps the RSC payload + DOM sane for huge reads). */
const OUTPUT_CAP = 8000;
const LOG_CAP = 6;

type Json = Record<string, unknown>;

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

const ANSI = /\x1b\[[0-9;]*[A-Za-z]/g;

export function stripAnsi(text: string): string {
  return text.replace(ANSI, "");
}

function cap(text: string, max = OUTPUT_CAP): string {
  return text.length > max ? `${text.slice(0, max)}\n… (${text.length - max} more chars truncated)` : text;
}

function basename(path: string): string {
  const clean = path.replace(/\/+$/, "");
  return clean.slice(clean.lastIndexOf("/") + 1) || clean;
}

export function countDiff(diff: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const line of diff.split("\n")) {
    if (line.startsWith("+++") || line.startsWith("---")) continue;
    if (line.startsWith("+")) added += 1;
    else if (line.startsWith("-")) removed += 1;
  }
  return { added, removed };
}

/** gateway inline_diff: "  ┊ review diff\na/x → b/x\n@@ …\n+line" (ANSI-colored). */
function cleanInlineDiff(raw: string): string {
  return stripAnsi(raw)
    .split("\n")
    .filter((line) => !/^\s*┊/.test(line))
    .join("\n")
    .trim();
}

function kindFor(tool: string): StepKind {
  switch (tool) {
    case "terminal":
    case "execute_code":
    case "process":
    case "browser_exec":
      return "command";
    case "patch":
    case "skill_manage":
      return "edit";
    case "write_file":
      return "write";
    case "read_file":
      return "read";
    case "search_files":
    case "tool_search":
    case "session_search":
      return "search";
    case "web_search":
    case "web_extract":
      return "web";
    case "delegate_task":
      return "agent";
    default:
      return tool.startsWith("browser_") ? "web" : "tool";
  }
}

function stepLabel(tool: string, kind: StepKind, args: Json | null, context?: string): string {
  if (kind === "edit" || kind === "write" || kind === "create" || kind === "read") {
    const path = str(args?.path);
    if (path && tool !== "skill_manage") return basename(path);
  }
  if (kind === "command") {
    const command = str(args?.command) ?? str(args?.code);
    if (command) return oneLine(command, 160);
  }
  if (context) return oneLine(context, 160);
  return argLabel(tool, args);
}

/**
 * clarify args → questions. Hermes batch shape first
 * (`questions: [{question, choices?, multi_select?}]`), then the legacy
 * single `{question, choices?, multi_select?}`.
 */
export function clarifyQuestions(args: Json | null): ClarifyQuestion[] {
  if (!args) return [];
  const one = (raw: unknown): ClarifyQuestion | null => {
    const entry = asObject(raw);
    const question = str(entry?.question)?.trim();
    if (!entry || !question) return null;
    const choices = strList(entry.choices ?? entry.options)
      .map((c) => c.trim())
      .filter(Boolean);
    return { question, choices, multi: entry.multi_select === true && choices.length > 0 };
  };
  if (Array.isArray(args.questions)) {
    const list = args.questions.map(one).filter((q): q is ClarifyQuestion => q !== null);
    if (list.length > 0) return list;
  }
  const single = one(args);
  return single ? [single] : [];
}

/** Plain-text form (copy, fallback rendering): question, then its choices. */
export function formatClarify(questions: readonly ClarifyQuestion[]): string {
  return questions
    .map((q, index) => {
      const head = questions.length > 1 ? `${index + 1}. ${q.question}` : q.question;
      const lines = [head];
      if (q.choices.length > 0) {
        lines.push(`${q.multi ? "Pilihan (boleh lebih dari satu)" : "Pilihan"}: ${q.choices.join(" · ")}`);
      }
      if (q.status === "answered" && q.answer?.length) lines.push(`Jawaban: ${q.answer.join(", ")}`);
      else if (q.status === "skipped") lines.push("Jawaban: (dilewati)");
      return lines.join("\n");
    })
    .join("\n\n");
}

function stepInput(tool: string, kind: StepKind, args: Json | null): string | undefined {
  if (!args) return undefined;
  if (tool === "clarify") {
    const questions = clarifyQuestions(args);
    if (questions.length > 0) return cap(formatClarify(questions), 4000);
  }
  if (kind === "command") {
    const command = str(args.command) ?? str(args.code);
    if (command) return cap(command, 4000);
  }
  if (tool === "write_file") {
    const path = str(args.path);
    const content = typeof args.content === "string" ? args.content : "";
    return cap(`${path ?? ""}${content ? `\n\n${content}` : ""}`, 4000);
  }
  if (tool === "patch") return str(args.path);
  try {
    const text = JSON.stringify(args, null, 2);
    return text === "{}" ? undefined : cap(text, 4000);
  } catch {
    return undefined;
  }
}

/** Fill output/diff/exit/files from a tool result (live or history). */
function applyResult(step: ToolStep, args: Json | null, rawResult: unknown, inlineDiff?: string): ToolStep {
  const text = typeof rawResult === "string" ? rawResult : rawResult == null ? "" : JSON.stringify(rawResult);
  const data = asObject(text);
  const next: ToolStep = { ...step };

  if (step.kind === "command" && data) {
    const output = typeof data.output === "string" ? data.output : "";
    const error = str(data.error);
    next.output = cap([output, error ? `error: ${error}` : ""].filter(Boolean).join("\n"));
    if (typeof data.exit_code === "number") next.exitCode = data.exit_code;
    return next;
  }

  if (step.tool === "patch" || step.tool === "write_file") {
    const diff = str(data?.diff) ?? (inlineDiff ? cleanInlineDiff(inlineDiff) : undefined);
    if (diff) {
      next.diff = cap(diff);
      const counts = countDiff(diff);
      next.added = counts.added;
      next.removed = counts.removed;
      // A diff against /dev/null (or "@@ -0,0") means a new file.
      if (step.tool === "write_file") {
        next.kind = /@@ -0,0 /.test(diff) ? "create" : "edit";
      }
    }
    const files = [
      ...strList(data?.files_created),
      ...strList(data?.files_modified),
      ...strList(data?.files_deleted),
    ];
    const resolved = str(data?.resolved_path) ?? str(args?.path);
    next.files = files.length > 0 ? [...new Set(files)] : resolved ? [resolved] : undefined;
    if (strList(data?.files_created).length > 0 && step.tool === "patch") next.kind = "create";
    const error = str(data?.error);
    if (error) next.output = cap(error);
    return next;
  }

  if (step.tool === "clarify") {
    const base = step.clarify ?? clarifyQuestions(args);
    const responses = Array.isArray(data?.responses) ? (data.responses as unknown[]) : null;
    if (responses && base.length > 0) {
      next.clarify = base.map((q, index) => {
        const entry = asObject(responses[index]);
        if (!entry) return q;
        const value = entry.user_response;
        const answer =
          typeof value === "string" ? [value] : Array.isArray(value) ? strList(value) : undefined;
        const status = str(entry.status);
        return {
          ...q,
          answer: answer && answer.length > 0 ? answer : undefined,
          status: status === "answered" || status === "skipped" || status === "unanswered" ? status : undefined,
        };
      });
      // The readable block carries the answers — no JSON dump below it.
      next.input = cap(formatClarify(next.clarify), 4000);
      const error = str(data?.error);
      if (error) next.output = cap(error);
      return next;
    }
    if (data && str(data.error)) {
      next.output = cap(str(data.error)!);
      return next;
    }
  }

  if (step.kind === "agent" && data && Array.isArray(data.results)) {
    const lines = (data.results as unknown[])
      .map((raw, index) => {
        const entry = asObject(raw);
        if (!entry) return "";
        const status = str(entry.status) ?? "done";
        const summary = str(entry.summary) ?? str(entry.error) ?? "";
        return `#${typeof entry.task_index === "number" ? entry.task_index + 1 : index + 1} ${status}${summary ? ` — ${summary}` : ""}`;
      })
      .filter(Boolean);
    next.output = cap(lines.join("\n\n"));
    return next;
  }

  if (data) {
    try {
      next.output = cap(JSON.stringify(data, null, 2));
    } catch {
      next.output = cap(text);
    }
  } else if (text) {
    next.output = cap(text);
  }
  return next;
}

/* ------------------------------------------------------------------ */
/* Immutable entry updates                                             */
/* ------------------------------------------------------------------ */

export function newTurn(id: string, at?: number, running = true): TurnActivity {
  return { id, running, startedAt: at, entries: [] };
}

function findStep(turn: TurnActivity, id: string): number {
  return turn.entries.findIndex((entry) => entry.type === "tool" && entry.id === id);
}

function replaceEntry(turn: TurnActivity, index: number, entry: TurnEntry): TurnActivity {
  const entries = turn.entries.slice();
  entries[index] = entry;
  return { ...turn, entries };
}

export function startStep(
  turn: TurnActivity,
  id: string,
  tool: string,
  args: Json | null,
  at?: number,
  context?: string
): TurnActivity {
  if (findStep(turn, id) >= 0) return turn;
  const kind = kindFor(tool);
  const step: ToolStep = {
    type: "tool",
    id,
    tool,
    kind,
    label: stepLabel(tool, kind, args, context),
    status: "running",
    startedAt: at,
    input: stepInput(tool, kind, args),
  };
  if (tool === "clarify") {
    const questions = clarifyQuestions(args);
    if (questions.length > 0) step.clarify = questions;
  }
  return { ...turn, entries: [...turn.entries, step] };
}

export function completeStep(
  turn: TurnActivity,
  id: string,
  options: {
    tool: string;
    args: Json | null;
    result: unknown;
    isError: boolean;
    at?: number;
    durationMs?: number;
    approx?: boolean;
    inlineDiff?: string;
    context?: string;
  }
): TurnActivity {
  let index = findStep(turn, id);
  let next = turn;
  if (index < 0) {
    // Result without a start (transcript tail cut, or attached mid-call).
    next = startStep(turn, id, options.tool, options.args, options.at, options.context);
    index = findStep(next, id);
  }
  const prev = next.entries[index] as ToolStep;
  const startedAt = prev.startedAt ?? options.at;
  const durationMs =
    options.durationMs ??
    (startedAt !== undefined && options.at !== undefined ? Math.max(0, options.at - startedAt) : undefined);
  let step: ToolStep = {
    ...prev,
    status: options.isError ? "error" : "ok",
    startedAt,
    endedAt: options.at,
    durationMs,
    approx: options.approx,
    progress: undefined,
  };
  step = applyResult(step, options.args, options.result, options.inlineDiff);
  if (step.kind === "command" && typeof step.exitCode === "number" && step.exitCode !== 0) {
    step.status = "error";
  }
  return replaceEntry(next, index, step);
}

export function appendThought(turn: TurnActivity, text: string, at?: number): TurnActivity {
  if (!text) return turn;
  const last = turn.entries[turn.entries.length - 1];
  if (last?.type === "thought") {
    return replaceEntry(turn, turn.entries.length - 1, { ...last, text: last.text + text });
  }
  const thought: ThoughtStep = { type: "thought", id: `${turn.id}:t${turn.entries.length}`, text, at };
  return { ...turn, entries: [...turn.entries, thought] };
}

export function appendNote(turn: TurnActivity, text: string, at?: number): TurnActivity {
  const clean = text.trim();
  if (!clean) return turn;
  const note: NoteStep = { type: "note", id: `${turn.id}:n${turn.entries.length}`, text: clean, at };
  return { ...turn, entries: [...turn.entries, note] };
}

/** Close the turn: settle stragglers, add the reasoning fallback. */
export function finishTurn(
  turn: TurnActivity,
  options: { at?: number; status?: TurnActivity["status"]; reasoning?: string }
): TurnActivity {
  const settled: StepStatus = options.status === "error" || options.status === "interrupted" ? "error" : "ok";
  let entries = turn.entries.map((entry) =>
    entry.type === "tool" && entry.status === "running"
      ? {
          ...entry,
          status: settled,
          endedAt: options.at,
          durationMs:
            entry.startedAt !== undefined && options.at !== undefined ? options.at - entry.startedAt : undefined,
        }
      : entry
  );
  // Reasoning without live deltas (show_reasoning off): the complete frame
  // still carries the turn's reasoning — put it first, where it happened.
  const reasoning = options.reasoning?.trim();
  if (reasoning && !entries.some((entry) => entry.type === "thought")) {
    entries = [{ type: "thought", id: `${turn.id}:t-final`, text: reasoning, at: turn.startedAt }, ...entries];
  }
  return {
    ...turn,
    entries,
    running: false,
    hint: undefined,
    endedAt: options.at ?? turn.endedAt,
    status: options.status ?? "complete",
  };
}

/* ------------------------------------------------------------------ */
/* Live reducer                                                        */
/* ------------------------------------------------------------------ */

/** Event types that belong to a running turn (create one if we attached mid-turn). */
export const TURN_EVENT_TYPES = new Set([
  "agent.step",
  "thinking.delta",
  "reasoning.delta",
  "tool.generating",
  "tool.start",
  "tool.progress",
  "tool.complete",
  "subagent.start",
  "subagent.spawn_requested",
  "subagent.tool",
  "subagent.thinking",
  "subagent.progress",
  "subagent.complete",
]);

function hintFromThinking(text: string): string | undefined {
  // "◉_◉ cogitating..." → "Cogitating"
  const word = text.trim().split(/\s+/).pop()?.replace(/[.…]+$/, "");
  if (!word || !/^[a-z-]+$/i.test(word)) return text.trim() ? "Thinking" : undefined;
  return word.charAt(0).toUpperCase() + word.slice(1);
}

function applySubagent(turn: TurnActivity, type: string, payload: Json, now: number): TurnActivity {
  // Attach to the running delegate_task step (newest first).
  let index = -1;
  for (let i = turn.entries.length - 1; i >= 0; i -= 1) {
    const entry = turn.entries[i];
    if (entry.type === "tool" && entry.kind === "agent" && entry.status === "running") {
      index = i;
      break;
    }
  }
  let next = turn;
  if (index < 0) {
    const id = `sub:${str(payload.subagent_id) ?? `${str(payload.goal) ?? "task"}#${String(payload.task_index ?? 0)}`}`;
    index = findStep(next, id);
    if (index < 0) {
      next = startStep(next, id, "delegate_task", { goal: str(payload.goal) ?? "subagent" }, now);
      index = findStep(next, id);
    }
  }
  const step = next.entries[index] as ToolStep;
  const count = typeof payload.task_count === "number" && payload.task_count > 1 ? payload.task_count : 0;
  const prefix = count ? `#${Number(payload.task_index ?? 0) + 1} ` : "";
  let line: string | undefined;
  if (type === "subagent.tool") {
    const tool = str(payload.tool_name);
    const preview = str(payload.tool_preview) ?? str(payload.text);
    line = tool ? `${tool}${preview ? `: ${preview}` : ""}` : preview;
  } else if (type === "subagent.start") {
    line = `started: ${oneLine(str(payload.goal) ?? "task", 100)}`;
  } else if (type === "subagent.complete") {
    line = `${str(payload.status) ?? "done"}${str(payload.summary) ? ` — ${str(payload.summary)}` : ""}`;
  } else if (type === "subagent.progress") {
    line = str(payload.text);
  }
  if (!line) return next;
  const log = [...(step.log ?? []), oneLine(`${prefix}${line}`, 200)].slice(-LOG_CAP);
  return replaceEntry(next, index, { ...step, log });
}

/**
 * Fold one live gateway event into the running turn. Returns the same object
 * when nothing changed. `message.start` / `message.complete` are handled by
 * the caller (they open/close the turn and attach it to a message).
 */
export function applyTurnEvent(turn: TurnActivity, event: GatewayEvent, now: number): TurnActivity {
  // Reconnect catch-up replays frames the socket already delivered.
  const epoch = typeof event.replay_epoch === "string" ? event.replay_epoch : undefined;
  const seq = typeof event.seq === "number" ? event.seq : undefined;
  if (epoch && seq !== undefined) {
    if (turn.cursor && turn.cursor.epoch === epoch && seq <= turn.cursor.seq) return turn;
    turn = { ...turn, cursor: { epoch, seq } };
  }

  const payload = asObject(event.payload) ?? {};
  switch (event.type) {
    case "thinking.delta": {
      const text = typeof payload.text === "string" ? payload.text : "";
      return { ...turn, hint: hintFromThinking(text) };
    }
    case "tool.generating": {
      const name = str(payload.name);
      return { ...turn, hint: name ? `Writing ${name} call` : "Preparing a tool call" };
    }
    case "reasoning.delta": {
      const text = typeof payload.text === "string" ? payload.text : "";
      return { ...appendThought(turn, text, now), hint: "Thinking" };
    }
    case "tool.start": {
      const id = str(payload.tool_id) ?? str(payload.tool_call_id);
      if (!id) return turn;
      const tool = str(payload.name) ?? str(payload.tool_name) ?? "tool";
      return {
        ...startStep(turn, id, tool, asObject(payload.args), now, str(payload.context)),
        hint: undefined,
      };
    }
    case "tool.progress": {
      const id = str(payload.tool_id);
      const index = id ? findStep(turn, id) : -1;
      if (index < 0) return turn;
      const step = turn.entries[index] as ToolStep;
      const percent = typeof payload.percent === "number" ? ` ${Math.round(payload.percent)}%` : "";
      const message = str(payload.message);
      return replaceEntry(turn, index, { ...step, progress: `${message ?? "working"}${percent}` });
    }
    case "tool.complete": {
      const id = str(payload.tool_id) ?? str(payload.tool_call_id);
      if (!id) return turn;
      const tool = str(payload.name) ?? str(payload.tool_name) ?? "tool";
      return completeStep(turn, id, {
        tool,
        args: asObject(payload.args),
        result: payload.result,
        isError: payload.is_error === true,
        at: now,
        durationMs: typeof payload.duration_s === "number" ? Math.round(payload.duration_s * 1000) : undefined,
        inlineDiff: typeof payload.inline_diff === "string" ? payload.inline_diff : undefined,
        context: str(payload.context),
      });
    }
    default:
      if (event.type.startsWith("subagent.")) return applySubagent(turn, event.type, payload, now);
      return turn;
  }
}

/* ------------------------------------------------------------------ */
/* History (transcript rows)                                           */
/* ------------------------------------------------------------------ */

interface HistoryCall {
  tool: string;
  args: Json | null;
}

/** Per-transcript state: tool_call_id → call (pairs tool rows with their call). */
export type HistoryCalls = Map<string, HistoryCall>;

/** An assistant row that carries tool calls (and maybe reasoning / interim text). */
export function historyAssistant(
  turn: TurnActivity,
  row: Json,
  text: string,
  at: number | undefined,
  calls: HistoryCalls
): TurnActivity {
  let next = turn;
  const reasoning = str(row.reasoning_content) ?? str(row.reasoning);
  if (reasoning) next = appendThought(next, reasoning, at);
  if (text) next = appendNote(next, text, at);
  const toolCalls = Array.isArray(row.tool_calls) ? (row.tool_calls as Json[]) : [];
  for (const call of toolCalls) {
    const id = str(call?.id) ?? str(call?.call_id);
    const fn = asObject(call?.function);
    if (!id) continue;
    const tool = str(fn?.name) ?? "tool";
    const args = asObject(fn?.arguments);
    calls.set(id, { tool, args });
    next = startStep(next, id, tool, args, at);
  }
  return { ...next, approx: true };
}

/** A tool result row. */
export function historyTool(
  turn: TurnActivity,
  row: Json,
  result: string,
  at: number | undefined,
  calls: HistoryCalls
): TurnActivity {
  const id = str(row.tool_call_id);
  if (!id) return turn;
  const call = calls.get(id);
  const tool = call?.tool ?? str(row.tool_name) ?? str(row.name) ?? "tool";
  return completeStep(turn, id, {
    tool,
    args: call?.args ?? null,
    result,
    isError: failed(tool, result),
    at,
    approx: true,
  });
}

/* ------------------------------------------------------------------ */
/* Summary                                                             */
/* ------------------------------------------------------------------ */

export function summarize(turn: TurnActivity): TurnSummary {
  const files = new Set<string>();
  const summary: TurnSummary = {
    steps: 0,
    commands: 0,
    files: 0,
    added: 0,
    removed: 0,
    failed: 0,
    thoughts: 0,
    running: 0,
  };
  for (const entry of turn.entries) {
    if (entry.type === "thought") {
      summary.thoughts += 1;
      continue;
    }
    if (entry.type !== "tool") continue;
    summary.steps += 1;
    if (entry.kind === "command") summary.commands += 1;
    if (entry.status === "error") summary.failed += 1;
    if (entry.status === "running") summary.running += 1;
    if (entry.kind === "edit" || entry.kind === "create" || entry.kind === "write") {
      for (const path of entry.files ?? [entry.label]) files.add(path);
    }
    summary.added += entry.added ?? 0;
    summary.removed += entry.removed ?? 0;
  }
  summary.files = files.size;
  return summary;
}

/** "0.4s", "26s", "1m 24s", "1h 3m". */
export function formatElapsed(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) return "";
  if (ms < 1000) return `${(ms / 1000).toFixed(1)}s`;
  const total = Math.round(ms / 1000);
  if (total < 60) return `${total}s`;
  const minutes = Math.floor(total / 60);
  if (minutes < 60) return `${minutes}m ${total % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

export function hasActivity(turn: TurnActivity | null | undefined): turn is TurnActivity {
  return !!turn && (turn.entries.length > 0 || turn.running);
}
