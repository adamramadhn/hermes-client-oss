/**
 * Inspector feed shapes derived from REAL gateway data (transcript history +
 * live WS events). Pure, client-safe.
 */

export type ActivityStatus = "running" | "ok" | "error";
export type ActivityKind = "terminal" | "file-edit" | "file-new" | "bot" | "tool";

export interface ActivityRow {
  /** tool_call_id (stable across history + live). */
  id: string;
  tool: string;
  kind: ActivityKind;
  /** Short human label: the command, path, or tool summary. */
  label: string;
  /** Epoch ms. */
  startedAt?: number;
  endedAt?: number;
  durationMs?: number;
  status: ActivityStatus;
  /** Duration estimated from persisted timestamps (history), not measured. */
  approx?: boolean;
  /** Preformatted time (mock data only). */
  timeLabel?: string;
}

export interface ArtifactRow {
  path: string;
  name: string;
  dir: string;
  change: "A" | "M" | "D";
  /** Epoch ms of the latest touch. */
  at?: number;
}

export interface SubagentRow {
  id: string;
  name: string;
  status: "working" | "done" | "error";
  model?: string;
  startedAt?: number;
  endedAt?: number;
  tools: string[];
  /** Recent progress lines (last gets the caret while working). */
  stream: string[];
  /** Preformatted meta line (mock data only). */
  lineage?: string;
}

export interface InspectorFeed {
  activity: ActivityRow[];
  artifacts: ArtifactRow[];
  subagents: SubagentRow[];
  /** Paths read/touched this session (decides A vs M for write_file). */
  seen: string[];
}

export const EMPTY_FEED: InspectorFeed = { activity: [], artifacts: [], subagents: [], seen: [] };
