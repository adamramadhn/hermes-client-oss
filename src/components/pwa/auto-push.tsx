"use client";

import { useEffect } from "react";

import { maybeAutoEnablePush, pushSupported } from "@/lib/push/subscribe";

/**
 * Push notifications are ON by default: mounted once in the root layout
 * (not per session), it prompts at most once per browser and subscribes
 * silently when permission already exists. The user's "off" choice is
 * persisted and never overridden. Failures are silent — no toast spam.
 */
export function AutoPush() {
  useEffect(() => {
    // Matches RegisterSW: the worker only exists in production builds.
    if (process.env.NODE_ENV !== "production") return;
    if (!pushSupported()) return;
    void maybeAutoEnablePush();
  }, []);

  return null;
}
