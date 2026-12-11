import { NextRequest, NextResponse } from "next/server";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { linksForSession } from "@/lib/t3/links";
import { t3StatusConfig } from "@/lib/t3/status-config";

const headers = { "Cache-Control": "no-store" };
const execFileAsync = promisify(execFile);

/**
 * GET /api/gw/t3/status?session_id=<id> — live progress of the T3 threads
 * linked to a Hermes session. READ-ONLY toward T3: `t3 thread show <id>
 * --json` (fixed argv, no shell, strict 10s timeout) plus one read-only
 * sqlite probe for the latest run's start time. Unknown/gone threads degrade
 * to state "unknown"; the route never fails because of one bad thread.
 * Paths/enable come from src/lib/t3/status-config.ts (T5: `T3_STATUS=off` under
 * the non-root unit → nothing is executed, every thread is "unknown").
 */
export const runtime = "nodejs";

interface ThreadShow {
  thread?: {
    threadId?: unknown;
    title?: unknown;
    status?: unknown;
    providerInstanceId?: unknown;
    model?: unknown;
    updatedAt?: unknown;
  };
  messages?: { role?: unknown; text?: unknown }[];
}

let t3Bin: string | null = null;

/** `t3` from PATH, falling back to the known install path (fixed strings). */
async function resolveT3(candidates: string[]): Promise<string | null> {
  if (t3Bin) return t3Bin;
  for (const candidate of candidates) {
    try {
      await execFileAsync(candidate, ["--version"], { timeout: 5000 });
      t3Bin = candidate;
      return t3Bin;
    } catch (error) {
      const code = (error as { code?: unknown }).code;
      if (code !== "ENOENT") {
        t3Bin = candidate; // exists; the --version probe just failed oddly
        return t3Bin;
      }
    }
  }
  return null;
}

/** Latest run's request time (turn start) for the elapsed readout. */
async function runStartedAt(threadId: string, db: string): Promise<string | null> {
  // thread_id is strictly hex/dash/`mcp:`-prefixed (validated upstream), so
  // embedding it in this fixed read-only query is injection-proof.
  const query = `SELECT requested_at FROM orchestration_v2_projection_runs WHERE thread_id='${threadId}' ORDER BY ordinal DESC LIMIT 1;`;
  try {
    const { stdout } = await execFileAsync("sqlite3", ["-readonly", db, query], { timeout: 3000 });
    const value = stdout.trim();
    return value || null;
  } catch {
    return null;
  }
}

function tailAssistantText(show: ThreadShow): string {
  const messages = Array.isArray(show.messages) ? show.messages : [];
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (message?.role === "assistant" && typeof message.text === "string" && message.text.trim()) {
      return message.text.trim().slice(0, 500);
    }
  }
  return "";
}

function normalizeStatus(status: unknown): "running" | "done" | "failed" | "unknown" {
  const value = typeof status === "string" ? status.toLowerCase() : "";
  if (value === "running" || value === "starting" || value === "queued") return "running";
  if (value === "completed" || value === "complete" || value === "done" || value === "settled") return "done";
  if (value === "failed" || value === "error" || value === "interrupted" || value === "timeout") return "failed";
  return "unknown";
}

async function threadStatus(threadId: string): Promise<{
  thread_id: string;
  title: string;
  state: "running" | "done" | "failed" | "unknown";
  provider: string;
  model: string;
  tail: string;
  updated_at: string | null;
  run_started_at: string | null;
}> {
  const base = {
    thread_id: threadId,
    title: "",
    state: "unknown" as const,
    provider: "",
    model: "",
    tail: "",
    updated_at: null as string | null,
    run_started_at: null as string | null,
  };
  const cfg = t3StatusConfig();
  if (!cfg.enabled) return base;
  const bin = await resolveT3(cfg.bins);
  if (!bin) return base;
  try {
    const { stdout } = await execFileAsync(
      bin,
      ["thread", "show", threadId, "--json", "--messages", "6"],
      { timeout: 10_000, maxBuffer: 1024 * 1024 }
    );
    const show = JSON.parse(stdout) as ThreadShow;
    const thread = show.thread ?? {};
    const str = (value: unknown): string => (typeof value === "string" ? value : "");
    const runStarted =
      normalizeStatus(thread.status) === "running" ? await runStartedAt(threadId, cfg.db) : null;
    return {
      thread_id: str(thread.threadId) || threadId,
      title: str(thread.title),
      state: normalizeStatus(thread.status),
      provider: str(thread.providerInstanceId),
      model: str(thread.model),
      tail: tailAssistantText(show),
      updated_at: str(thread.updatedAt) || null,
      run_started_at: runStarted,
    };
  } catch {
    // Unknown/gone thread (CLI exit 1) or timeout → graceful neutral card.
    return base;
  }
}

export async function GET(request: NextRequest) {
  const sessionId = (request.nextUrl.searchParams.get("session_id") ?? "").trim();
  if (!sessionId || sessionId.length > 200) {
    return NextResponse.json({ ok: false, reason: "session_id wajib diisi" }, { status: 400, headers });
  }
  const links = await linksForSession(sessionId);
  if (links.length === 0) {
    return NextResponse.json({ ok: true, threads: [] }, { headers });
  }
  const threads = await Promise.all(links.map((link) => threadStatus(link.thread_id)));
  return NextResponse.json({ ok: true, threads }, { headers });
}

export const dynamic = "force-dynamic";
