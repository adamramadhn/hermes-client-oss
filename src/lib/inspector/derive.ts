/**
 * Pure derivation of the Inspector feed from REAL gateway data.
 *
 * Sources (verified against the gateway, see M6 notes):
 * - History: GET /api/sessions/{id}/messages rows — assistant `tool_calls[]`
 *   (id, function.name, function.arguments JSON) paired with `tool` rows by
 *   `tool_call_id` (content = result JSON, timestamp = persisted-at).
 * - Live WS events (gateway/run_turn_progress.py):
 *   `tool.start`    {tool_id, name, context, args}
 *   `tool.complete` {…start, is_error, result, duration_s?}  (duration_s local-only)
 *   `subagent.*`    {goal, task_index, subagent_id?, model?, toolsets?, tool_name?,
 *                    text?, status?, duration_seconds?, files_written?}  (local sessions only)
 * - Files: `patch` result {files_created, files_modified, files_deleted};
 *   `write_file` result {files_modified:[resolved]} (no "new" flag — see markWrite).
 * - Subagents on messaging-lane sessions only surface as `delegate_task` tool
 *   calls; its result is {results:[{task_index,status,summary,model,
 *   duration_seconds,tool_trace:[{tool}]}]}.
 */
import type { GatewayEvent, GatewayMessagesResponse } from "@/lib/gateway/types";
import {
  EMPTY_FEED,
  type ActivityKind,
  type ActivityRow,
  type ActivityStatus,
  type ArtifactRow,
  type InspectorFeed,
  type SubagentRow,
} from "@/lib/inspector/types";

const MAX_ACTIVITY = 300;
const MAX_STREAM = 4;

type Json = Record<string, unknown>;

/* ---------------- small helpers ---------------- */

export function asObject(value: unknown): Json | null {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Json;
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (!text.startsWith("{")) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Json) : null;
  } catch {
    return null;
  }
}

export function str(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

export function strList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string" && !!v) : [];
}

export function oneLine(text: string, max = 140): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** Mirrors agent/display.py _PRIMARY_ARGS / _FALLBACK_PREVIEW_KEYS. */
const PRIMARY_ARG: Record<string, string> = {
  terminal: "command",
  web_search: "query",
  web_extract: "urls",
  read_file: "path",
  write_file: "path",
  patch: "path",
  search_files: "pattern",
  browser_navigate: "url",
  browser_click: "ref",
  browser_type: "text",
  image_generate: "prompt",
  text_to_speech: "text",
  vision_analyze: "question",
  skill_view: "name",
  skills_list: "category",
  cronjob_manage: "action",
  execute_code: "code",
  browser_exec: "code",
  delegate_task: "goal",
  skill_manage: "name",
};
const FALLBACK_KEYS = ["query", "text", "command", "path", "name", "prompt", "code", "goal"];

export function argLabel(tool: string, args: Json | null): string {
  if (!args) return tool;
  const special = batchLabel(tool, args);
  if (special) return oneLine(special);
  if (tool === "delegate_task") {
    const goals = delegateGoals(args);
    if (goals.length > 1) return `${goals.length} tasks: ${goals.join(" | ")}`;
  }
  const key = PRIMARY_ARG[tool] ?? FALLBACK_KEYS.find((k) => k in args);
  const value = key ? args[key] : undefined;
  const text = Array.isArray(value) ? value.join(", ") : typeof value === "string" ? value : "";
  return text ? oneLine(text) : tool;
}

/** Tools whose args are batches (observed in real transcripts). */
function batchLabel(tool: string, args: Json): string | undefined {
  const first = (key: string): Json | null => {
    const list = args[key];
    return Array.isArray(list) && list[0] && typeof list[0] === "object" ? (list[0] as Json) : null;
  };
  const more = (key: string) => {
    const list = args[key];
    return Array.isArray(list) && list.length > 1 ? ` (+${list.length - 1})` : "";
  };
  switch (tool) {
    case "tool_call": {
      // MCP dispatch: {calls:[{name:"mcp__server__tool", arguments}]}
      const name = str(first("calls")?.name);
      return name ? `${name.replace(/^mcp__/, "").replace(/__/g, " · ")}${more("calls")}` : undefined;
    }
    case "skill_manage":
    case "memory": {
      const op = first("operations");
      if (!op) return undefined;
      const action = str(op.action) ?? "update";
      const target =
        str(op.name) ??
        str(op.content)?.match(/^name:\s*(.+)$/m)?.[1] ??
        str(op.content)?.split("\n")[0];
      return `${tool === "memory" ? "memory" : "skill"} ${action}${target ? `: ${target}` : ""}${more("operations")}`;
    }
    case "clarify": {
      // Batch `questions[].question` (Hermes), then the single `question`.
      const question = str(first("questions")?.question) ?? str(args.question);
      return question ? `${question}${more("questions")}` : undefined;
    }
    case "tool_search":
    case "tool_describe": {
      const list = strList(args.queries ?? args.names);
      return list.length ? list.join(", ") : undefined;
    }
    default:
      return undefined;
  }
}

function kindFor(tool: string): ActivityKind {
  if (tool === "terminal" || tool === "execute_code" || tool === "process") return "terminal";
  if (tool === "write_file" || tool === "patch" || tool === "skill_manage") return "file-edit";
  if (tool === "delegate_task") return "bot";
  return "tool";
}

/** Same verdict order as agent/display.py _detect_tool_failure (subset). */
export function failed(tool: string, result: unknown): boolean {
  const data = asObject(result);
  if (!data) return false;
  if (tool === "terminal") {
    const code = data.exit_code;
    return typeof code === "number" && code !== 0;
  }
  if (data.success === false) return true;
  if (str(data.error)) return true;
  const status = str(data.status);
  return status === "error" || status === "failed";
}

function delegateGoals(args: Json): string[] {
  const tasks = Array.isArray(args.tasks) ? args.tasks : null;
  if (tasks) {
    return tasks
      .map((task) => (task && typeof task === "object" ? str((task as Json).goal) : undefined))
      .filter((goal): goal is string => !!goal)
      .map((goal) => oneLine(goal, 80));
  }
  const goal = str(args.goal);
  return goal ? [oneLine(goal, 80)] : [];
}

function splitPath(path: string): { name: string; dir: string } {
  const clean = path.replace(/\/+$/, "");
  const at = clean.lastIndexOf("/");
  return at < 0 ? { name: clean, dir: "" } : { name: clean.slice(at + 1), dir: clean.slice(0, at) || "/" };
}

/* ---------------- immutable feed updates ---------------- */

function upsertActivity(feed: InspectorFeed, id: string, patch: Partial<ActivityRow> & { tool: string }): InspectorFeed {
  const index = feed.activity.findIndex((row) => row.id === id);
  let activity: ActivityRow[];
  if (index >= 0) {
    activity = feed.activity.slice();
    activity[index] = { ...activity[index], ...patch };
  } else {
    const row: ActivityRow = {
      id,
      kind: kindFor(patch.tool),
      label: patch.tool,
      status: "running",
      ...patch,
    };
    activity = [...feed.activity, row].slice(-MAX_ACTIVITY);
  }
  return { ...feed, activity };
}

function touchArtifact(
  feed: InspectorFeed,
  path: string,
  change: ArtifactRow["change"],
  at?: number
): InspectorFeed {
  const index = feed.artifacts.findIndex((row) => row.path === path);
  if (index < 0) {
    return { ...feed, artifacts: [...feed.artifacts, { path, ...splitPath(path), change, at }] };
  }
  const prev = feed.artifacts[index];
  // A stays A across later edits (net-new this session); D always wins;
  // a re-create after delete is A again.
  const next: ArtifactRow["change"] =
    change === "D" ? "D" : prev.change === "D" ? "A" : prev.change === "A" ? "A" : change;
  const artifacts = feed.artifacts.slice();
  artifacts[index] = { ...prev, change: next, at: at ?? prev.at };
  return { ...feed, artifacts };
}

/**
 * Paths the agent has read or touched this session — used to decide whether
 * a `write_file` (whose result carries no "created" flag) made a NEW file.
 * The gateway refuses blind overwrites of existing files without a prior read
 * (stale-write guard), so a write to a never-seen path is almost always new.
 */
type Seen = Set<string>;

function noteSeen(seen: Seen, tool: string, args: Json | null, result: Json | null) {
  if (tool !== "read_file" && tool !== "search_files") return;
  const path = str(result?.resolved_path) ?? str(args?.path);
  if (path) seen.add(path);
}

function applyFileResult(
  feed: InspectorFeed,
  seen: Seen,
  tool: string,
  args: Json | null,
  rawResult: unknown,
  isError: boolean,
  at?: number
): InspectorFeed {
  if (isError) return feed;
  const result = asObject(rawResult);
  if (tool === "patch") {
    let next = feed;
    for (const path of strList(result?.files_created)) next = touchArtifact(next, path, "A", at);
    for (const path of strList(result?.files_modified)) next = touchArtifact(next, path, "M", at);
    for (const path of strList(result?.files_deleted)) next = touchArtifact(next, path, "D", at);
    if (next === feed) {
      const path = str(result?.resolved_path) ?? str(args?.path);
      if (path) next = touchArtifact(next, path, "M", at);
    }
    for (const row of next.artifacts) seen.add(row.path);
    return next;
  }
  if (tool === "write_file") {
    const paths = strList(result?.files_modified);
    const resolved = str(result?.resolved_path) ?? str(args?.path);
    const all = paths.length > 0 ? paths : resolved ? [resolved] : [];
    let next = feed;
    for (const path of all) {
      const known = seen.has(path) || (!!resolved && seen.has(resolved)) || (!!args && seen.has(String(args.path)));
      next = touchArtifact(next, path, known ? "M" : "A", at);
      seen.add(path);
    }
    return next;
  }
  return feed;
}

/* ---------------- subagents ---------------- */

function mapSubStatus(status: string | undefined, fallback: SubagentRow["status"]): SubagentRow["status"] {
  if (!status) return fallback;
  if (status === "completed" || status === "complete" || status === "done") return "done";
  if (status === "queued" || status === "running" || status === "started") return "working";
  return "error"; // failed / error / timeout / interrupted
}

function upsertSubagent(feed: InspectorFeed, id: string, patch: Partial<SubagentRow>): InspectorFeed {
  const index = feed.subagents.findIndex((row) => row.id === id);
  if (index < 0) {
    const row: SubagentRow = { id, name: "subagent", status: "working", tools: [], stream: [], ...patch };
    return { ...feed, subagents: [...feed.subagents, row] };
  }
  const subagents = feed.subagents.slice();
  subagents[index] = { ...subagents[index], ...patch };
  return { ...feed, subagents };
}

/** delegate_task tool call started → one working card per task. */
function delegateStart(feed: InspectorFeed, callId: string, args: Json | null, at?: number): InspectorFeed {
  const goals = args ? delegateGoals(args) : [];
  if (args && str(args.action) && str(args.action) !== "spawn") return feed; // list/steer/stop
  let next = feed;
  (goals.length > 0 ? goals : ["subagent"]).forEach((goal, index) => {
    const id = `${callId}#${index}`;
    if (next.subagents.some((row) => row.id === id)) return;
    next = upsertSubagent(next, id, {
      name: goal,
      status: "working",
      startedAt: at,
      tools: args ? strList(args.toolsets) : [],
    });
  });
  return next;
}

/** delegate_task tool call completed → fill model/duration/tools/summary. */
function delegateComplete(
  feed: InspectorFeed,
  callId: string,
  args: Json | null,
  rawResult: unknown,
  isError: boolean,
  at?: number
): InspectorFeed {
  if (args && str(args.action) && str(args.action) !== "spawn") return feed;
  let next = delegateStart(feed, callId, args, at);
  const result = asObject(rawResult);
  const results = Array.isArray(result?.results) ? (result.results as unknown[]) : null;
  if (!results) {
    // Background/async dispatch or an outright failure: settle the cards.
    for (const row of next.subagents.filter((r) => r.id.startsWith(`${callId}#`) && r.status === "working")) {
      const message = str(result?.error) ?? str(result?.message) ?? str(result?.status);
      next = upsertSubagent(next, row.id, {
        status: isError ? "error" : "done",
        endedAt: at,
        stream: message ? [oneLine(message, 160)] : row.stream,
      });
    }
    return next;
  }
  results.forEach((raw, position) => {
    const entry = asObject(raw);
    if (!entry) return;
    const index = typeof entry.task_index === "number" ? entry.task_index : position;
    const id = `${callId}#${index}`;
    const prev = next.subagents.find((row) => row.id === id);
    const duration = typeof entry.duration_seconds === "number" ? entry.duration_seconds * 1000 : undefined;
    const trace = Array.isArray(entry.tool_trace) ? entry.tool_trace : [];
    const traceTools = trace
      .map((step) => (step && typeof step === "object" ? str((step as Json).tool) : undefined))
      .filter((tool): tool is string => !!tool);
    const summary = str(entry.summary) ?? str(entry.error);
    const startedAt = prev?.startedAt ?? (at !== undefined && duration !== undefined ? at - duration : undefined);
    next = upsertSubagent(next, id, {
      status: mapSubStatus(str(entry.status), isError ? "error" : "done"),
      model: str(entry.model) ?? prev?.model,
      startedAt,
      endedAt: startedAt !== undefined && duration !== undefined ? startedAt + duration : at,
      tools: traceTools.length > 0 ? [...new Set(traceTools)] : (prev?.tools ?? []),
      stream: summary ? [oneLine(summary, 200)] : (prev?.stream ?? []),
    });
  });
  return next;
}

/** Live `subagent.*` frames (local sessions only). */
function applySubagentEvent(feed: InspectorFeed, type: string, payload: Json, now: number): InspectorFeed {
  const goal = str(payload.goal) ?? "subagent";
  let id = str(payload.subagent_id);
  // Adopt the card a delegate_task tool.start already opened for this goal.
  const adopt = feed.subagents.find(
    (row) => row.name === oneLine(goal, 80) && row.status === "working" && row.id.includes("#")
  );
  if (!id) id = adopt?.id ?? `goal:${goal}:${String(payload.task_index ?? 0)}`;
  const existingId = feed.subagents.some((row) => row.id === id) ? id : (adopt?.id ?? id);
  const prev = feed.subagents.find((row) => row.id === existingId);

  const tools = new Set(prev?.tools ?? []);
  for (const toolset of strList(payload.toolsets)) tools.add(toolset);
  const toolName = str(payload.tool_name);
  if (toolName) tools.add(toolName);

  const stream = prev?.stream.slice() ?? [];
  const line = str(payload.text) ?? str(payload.tool_preview);
  if (line && type !== "subagent.thinking") {
    stream.push(oneLine(toolName && type === "subagent.tool" ? `${toolName}: ${line}` : line, 160));
  }
  const done = type === "subagent.complete";
  const summary = done ? str(payload.summary) : undefined;
  if (summary) stream.push(oneLine(summary, 200));
  const duration = typeof payload.duration_seconds === "number" ? payload.duration_seconds * 1000 : undefined;
  const startedAt = prev?.startedAt ?? (done && duration !== undefined ? now - duration : now);

  let next = upsertSubagent(feed, existingId, {
    name: oneLine(goal, 80),
    model: str(payload.model) ?? prev?.model,
    status: done
      ? mapSubStatus(str(payload.status), "done")
      : mapSubStatus(str(payload.status), "working") === "error"
        ? "error"
        : "working",
    startedAt,
    endedAt: done ? (duration !== undefined ? startedAt + duration : now) : undefined,
    tools: [...tools],
    stream: stream.slice(-MAX_STREAM),
  });
  if (done) {
    for (const path of strList(payload.files_written)) next = touchArtifact(next, path, "M", now);
  }
  return next;
}

/* ---------------- public API ---------------- */

/** Fold one live gateway event into a feed (returns the same object if unchanged). */
export function applyGatewayEvent(feed: InspectorFeed, event: GatewayEvent, now: number): InspectorFeed {
  const payload = asObject(event.payload);
  if (!payload) return feed;
  const type = event.type;

  if (type === "tool.start" || type === "tool.complete") {
    const id = str(payload.tool_id) ?? str(payload.tool_call_id);
    const tool = str(payload.name) ?? str(payload.tool_name) ?? "tool";
    if (!id) return feed;
    const args = asObject(payload.args);
    const label = str(payload.context) ? oneLine(String(payload.context)) : argLabel(tool, args);
    const existing = feed.activity.find((row) => row.id === id);

    if (type === "tool.start") {
      let next = existing ? feed : upsertActivity(feed, id, { tool, label, startedAt: now, status: "running" });
      if (tool === "delegate_task") next = delegateStart(next, id, args, now);
      return next;
    }

    const isError = payload.is_error === true;
    const startedAt = existing?.startedAt ?? now;
    const durationMs =
      typeof payload.duration_s === "number" ? Math.round(payload.duration_s * 1000) : now - startedAt;
    let next = upsertActivity(feed, id, {
      tool,
      label: existing?.label ?? label,
      startedAt,
      endedAt: now,
      durationMs,
      status: isError ? "error" : "ok",
    });
    const seen: Seen = new Set([...next.seen, ...next.artifacts.map((row) => row.path)]);
    noteSeen(seen, tool, args, asObject(payload.result));
    next = applyFileResult(next, seen, tool, args, payload.result, isError, now);
    if (seen.size !== next.seen.length) next = { ...next, seen: [...seen] };
    if (tool === "patch" || tool === "write_file") {
      const created = next.artifacts.some((row) => row.change === "A" && row.at === now);
      if (created) next = upsertActivity(next, id, { tool, kind: "file-new" });
    }
    if (tool === "delegate_task") next = delegateComplete(next, id, args, payload.result, isError, now);
    return next;
  }

  if (type.startsWith("subagent.")) return applySubagentEvent(feed, type, payload, now);

  if (type === "message.complete") {
    // A turn that ended can't still have tools running; settle stragglers.
    if (!feed.activity.some((row) => row.status === "running")) return feed;
    const status = str(payload.status);
    const settled: ActivityStatus = status === "error" || status === "interrupted" ? "error" : "ok";
    return {
      ...feed,
      activity: feed.activity.map((row) =>
        row.status === "running" ? { ...row, status: settled, endedAt: now, durationMs: now - (row.startedAt ?? now) } : row
      ),
    };
  }
  return feed;
}

interface RawToolCall {
  id?: unknown;
  call_id?: unknown;
  function?: { name?: unknown; arguments?: unknown };
}

function rowText(row: Json): string {
  for (const key of ["content", "text"]) {
    const value = row[key];
    if (typeof value === "string") return value;
  }
  return "";
}

/**
 * Rebuild the feed from a transcript tail. Durations are approximate
 * (persisted-at of the tool row minus that of the calling assistant row),
 * flagged with `approx` so the UI can prefix "~".
 */
export function deriveInspectorFromTranscript(data: GatewayMessagesResponse): InspectorFeed {
  let feed: InspectorFeed = EMPTY_FEED;
  const seen: Seen = new Set();
  const calls = new Map<string, { tool: string; args: Json | null; at?: number }>();

  for (const raw of data.messages ?? []) {
    const row = raw as unknown as Json;
    const at = typeof row.timestamp === "number" ? row.timestamp * 1000 : Number(row.timestamp) * 1000 || undefined;

    if (row.role === "assistant" && Array.isArray(row.tool_calls)) {
      for (const call of row.tool_calls as RawToolCall[]) {
        const id = str(call?.id) ?? str(call?.call_id);
        const tool = str(call?.function?.name) ?? "tool";
        if (!id) continue;
        const args = asObject(call.function?.arguments);
        calls.set(id, { tool, args, at });
        feed = upsertActivity(feed, id, { tool, label: argLabel(tool, args), startedAt: at, status: "running" });
        if (tool === "delegate_task") feed = delegateStart(feed, id, args, at);
      }
      continue;
    }

    if (row.role === "tool") {
      const id = str(row.tool_call_id);
      if (!id) continue;
      const call = calls.get(id);
      const tool = call?.tool ?? str(row.tool_name) ?? str(row.name) ?? "tool";
      const args = call?.args ?? null;
      const result = rowText(row);
      const isError = failed(tool, result);
      const startedAt = call?.at ?? at;
      feed = upsertActivity(feed, id, {
        tool,
        label: call ? argLabel(tool, args) : tool,
        startedAt,
        endedAt: at,
        durationMs: startedAt !== undefined && at !== undefined ? Math.max(0, at - startedAt) : undefined,
        approx: true,
        status: isError ? "error" : "ok",
      });
      const before = feed.artifacts;
      noteSeen(seen, tool, args, asObject(result));
      feed = applyFileResult(feed, seen, tool, args, result, isError, at);
      if (feed.artifacts !== before && feed.artifacts.some((a) => a.change === "A" && a.at === at)) {
        feed = upsertActivity(feed, id, { tool, kind: "file-new" });
      }
      if (tool === "delegate_task") feed = delegateComplete(feed, id, args, result, isError, at);
    }
  }

  // Calls whose result row isn't in the tail (or never landed): don't show
  // them as eternally running — the turn is over unless the session is live.
  return {
    ...feed,
    seen: [...seen],
    activity: feed.activity.map((row) =>
      row.status === "running" && row.endedAt === undefined ? { ...row, status: "ok" as const, approx: true } : row
    ),
  };
}
