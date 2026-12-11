/**
 * Gateway wire + UI types. Pure and client-safe (no Node APIs, no secrets).
 */
import type { TurnActivity } from "@/lib/turn-activity/model";
import type { InternalNotice } from "@/lib/gateway/internal-notice";

/* ---------- REST wire shapes (subset we consume) ---------- */

export interface GatewaySessionRow {
  id: string;
  title?: string | null;
  preview?: string | null;
  message_count?: number;
  input_tokens?: number;
  output_tokens?: number;
  started_at?: number;
  ended_at?: number | null;
  last_active?: number;
  is_active?: boolean;
  archived?: boolean;
  pinned?: boolean;
  model?: string | null;
  source?: string | null;
  is_internal_child?: boolean;
  profile?: string | null;
}

export interface GatewaySessionsResponse {
  sessions: GatewaySessionRow[];
  total?: number;
  offset?: number;
}

export interface GatewayTranscriptMessage {
  role: "user" | "assistant" | "system" | "tool";
  text?: unknown;
  content?: unknown;
  row_id?: number;
  id?: number;
  timestamp?: number;
  display_kind?: string;
  /** Display-only projection (steer inner text, recovered compaction ask). */
  display_content?: string;
  tool_name?: string;
  name?: string;
  display_metadata?: unknown;
}

export interface GatewayMessagesResponse {
  session_id: string;
  profile?: string;
  messages: GatewayTranscriptMessage[];
  pagination?: {
    limit?: number;
    offset?: number;
    order?: "latest" | "oldest";
    returned?: number;
  };
}

/* ---------- Model routes (gateway web_routers/models.py) ---------- */

/** GET /api/model/info — resolved metadata for the configured model. */
export interface GatewayModelInfo {
  model: string;
  provider: string;
  /** Auto-detected from the provider (0 = unknown). */
  auto_context_length: number;
  /** Explicit config.yaml override (0 = unset). */
  config_context_length: number;
  /** What the agent actually uses: config override, else auto. */
  effective_context_length: number;
  capabilities?: {
    supports_tools?: boolean | null;
    supports_vision?: boolean | null;
    supports_reasoning?: boolean | null;
    context_window?: number | null;
    max_output_tokens?: number | null;
    model_family?: string | null;
  } | null;
}

/** One authenticated provider row of GET /api/model/options. */
export interface GatewayModelProviderRow {
  slug: string;
  name: string;
  is_current?: boolean;
  is_user_defined?: boolean;
  /** Curated model ids (strings). */
  models: string[];
  total_models?: number;
  source?: string;
  authenticated?: boolean;
  /** Rate-limited pool note (picker hint): {message, reset?…} — shown verbatim. */
  limit?: { message?: string; reset?: string | null } | string | null;
  warning?: string;
}

/** GET /api/model/options — grouped picker payload. */
export interface GatewayModelOptionsPayload {
  providers: GatewayModelProviderRow[];
  /** Current model id (top-level mirror of the current provider row). */
  model: string;
  provider: string;
}

/** POST /api/model/set request body (scope is fixed to "main" by our proxy). */
export interface GatewayModelSetRequest {
  scope: "main";
  provider: string;
  model: string;
  confirm_expensive_model?: boolean;
}

/** POST /api/model/set success body (HTTP 200, ok:true). */
export interface GatewayModelSetOk {
  ok: true;
  scope: string;
  provider: string;
  model: string;
  base_url?: string;
  gateway_tools?: unknown;
  stale_aux?: unknown;
  notice?: string;
}

/** POST /api/model/set HTTP-200 refusal asking for explicit confirmation. */
export interface GatewayModelSetConfirmRequired {
  ok: false;
  scope: string;
  provider: string;
  model: string;
  confirm_required: true;
  confirm_message: string;
}

export type GatewayModelSetResponse = GatewayModelSetOk | GatewayModelSetConfirmRequired;

/* ---------- WS event payloads (subset) ---------- */

export interface GatewayStreamDelta {
  text: string;
  rendered?: string | null;
}

export interface GatewayMessageComplete {
  text?: string | unknown;
  status?: "complete" | "error" | "interrupted" | null;
  usage?: { input_tokens?: number; output_tokens?: number } | null;
  error?: string | null;
  failure_reason?: string | null;
  warning?: string | null;
}

/** One `event` notification's params (subset of the full wire contract). */
export interface GatewayEvent {
  type: string;
  payload?: unknown;
  session_id?: string;
  seq?: number;
  replay_epoch?: string;
  /** Stamped on in-turn frames only (absent on out-of-turn publishes). */
  execution_generation?: number;
}

/* ---------- Control-plane payloads (verified vs gateway sources) ---------- */

/** `approval.request` event payload (gateway/session_pending_controls.py). */
export interface ApprovalRequestPayload {
  kind?: "approval";
  prompt_id: string;
  execution_generation: number;
  command?: string;
  description?: string;
  /** Option ids, e.g. ['once','deny','session','always']. */
  choices?: string[];
  timeout_s?: number;
}

/** `clarify.request` event payload. */
export interface ClarifyRequestPayload {
  kind?: "clarify";
  prompt_id: string;
  execution_generation: number;
  question?: string;
  choices?: string[];
  multi_select?: boolean;
  timeout_s?: number;
}

/** `approval.settled` / `clarify.settled` event payload. */
export interface PromptSettledPayload {
  prompt_id: string;
  execution_generation: number;
}

/** One queued admission on a `session.info` event. */
export interface QueuedAdmission {
  admission_id: string;
  status?: string;
  text?: string | null;
  /** Queued-row verbs the owner serves: 'steer' | 'replace'. */
  controls?: string[];
  steering?: boolean;
  input_id?: string | null;
  /** Typed internal admissions (process_complete, …) when the gateway sends it. */
  display_kind?: string | null;
}

/** `session.info` event payload (queue + generation + running flag). */
export interface SessionInfoPayload {
  stored_session_id?: string;
  pending?: QueuedAdmission[];
  running?: boolean;
  execution_generation?: number | null;
  revision?: number;
  authority_epoch?: number;
}

/* ---------- Same-origin proxy/SSE envelope ---------- */

export type GwEvent =
  | { kind: "state"; connected: boolean; reason?: string }
  | { kind: "event"; event: GatewayEvent };

/* ---------- UI shapes ---------- */

/** PWA session row (mock or real) rendered by rail + mobile list. */
export interface PwaSession {
  id: string;
  title: string;
  status: "working" | "approval" | "error" | "idle";
  time: string;
  preview: string;
  /** Epoch ms of last activity (live rows; absent on mock data). */
  lastActiveAt?: number;
}

/** One transcript/live message in the chat timeline. */
export interface LiveMessage {
  id: string;
  /**
   * `notice` = an internal gateway notification persisted as a role=user row
   * (background process done, async delegation result, heartbeat). Never
   * rendered as the user's own bubble — see lib/gateway/internal-notice.ts.
   */
  role: "user" | "assistant" | "system" | "tool" | "notice";
  text: string;
  toolName?: string;
  status?: "complete" | "error" | "interrupted";
  /** Wall-clock arrival, epoch ms (for the author-row timestamp). */
  ts?: number;
  /** Image URLs shown in a user bubble (object URLs or /api/gw/media refs). */
  images?: string[];
  /** Reasoning + tool steps of the assistant turn this reply closes. */
  activity?: TurnActivity;
  /** Card content when `role === "notice"`. */
  notice?: InternalNotice;
}
