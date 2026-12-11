"use client";

/**
 * Browser-side client for the same-origin T3 progress endpoint
 * (/api/gw/t3/status). Read-only toward T3 — the PWA never writes there.
 */
import { isAbort, laporSesiHabis, sesiHabisDariRespons, sesiHabisSetelahGagalJaringan } from "@/lib/auth/sesi-akses";

export interface T3ThreadStatus {
  thread_id: string;
  title: string;
  state: "running" | "done" | "failed" | "unknown";
  provider: string;
  model: string;
  /** Last assistant text, ≤500 chars. */
  tail: string;
  /** ISO timestamps (null = unknown). */
  updated_at: string | null;
  /** Latest run's start (turn begin) — the elapsed readout for running cards. */
  run_started_at: string | null;
}

export type T3StatusResult =
  | { ok: true; threads: T3ThreadStatus[] }
  | { ok: false };

export async function fetchT3ThreadStatus(
  sessionId: string,
  signal?: AbortSignal
): Promise<T3StatusResult> {
  try {
    const response = await fetch(
      `/api/gw/t3/status?session_id=${encodeURIComponent(sessionId)}`,
      { cache: "no-store", signal }
    );
    if (await sesiHabisDariRespons(response)) {
      laporSesiHabis();
      return { ok: false };
    }
    const contentType = response.headers.get("content-type") ?? "";
    if (!response.ok || contentType.includes("text/html")) return { ok: false };
    const data = (await response.json()) as
      | { ok: true; threads: T3ThreadStatus[] }
      | { ok: false };
    return data.ok ? { ok: true, threads: data.threads ?? [] } : { ok: false };
  } catch (error) {
    if (!isAbort(error) && (await sesiHabisSetelahGagalJaringan())) laporSesiHabis();
    return { ok: false };
  }
}
