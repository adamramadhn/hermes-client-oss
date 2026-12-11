"use client";

import { useEffect, useState } from "react";
import { Bell, BellOff, Loader2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import {
  disablePush,
  enablePush,
  getPushSubscription,
  pushSupported,
  writePushPref,
} from "@/lib/push/subscribe";

type PushState = "loading" | "unsupported" | "off" | "on" | "busy";

/**
 * Chat-header bell: the manual on/off control for Web Push (VAPID).
 * Auto-enable (root layout) turns it on by default; this bell is where the
 * user opts out. Reads the subscription through `serviceWorker.ready` (see
 * pushRegistration) so every session page shows the TRUE state — not the
 * not-yet-registered race. Off = bell-slash, on = filled accent bell.
 */
export function PushToggle({ onNotice }: { onNotice?: (message: string) => void }) {
  const [state, setState] = useState<PushState>("loading");

  useEffect(() => {
    if (!pushSupported()) {
      setState("unsupported");
      return;
    }
    let alive = true;
    void (async () => {
      const sub = await getPushSubscription();
      if (alive) setState(sub && Notification.permission === "granted" ? "on" : "off");
    })();
    return () => {
      alive = false;
    };
  }, []);

  const toggle = async () => {
    if (state === "unsupported") {
      onNotice?.("Push needs the installed app. Add Hermes to your Home Screen first.");
      return;
    }
    if (state !== "on" && state !== "off") return;
    const wasOn = state === "on";
    setState("busy");
    if (wasOn) {
      await disablePush(onNotice); // persists pref "off" — auto-enable respects it
      setState("off");
    } else {
      const ok = await enablePush(onNotice); // persists "blocked" on denial
      if (ok) writePushPref("on");
      setState(ok ? "on" : "off");
    }
  };

  const on = state === "on";
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Push notifications"
          aria-pressed={on}
          disabled={state === "loading" || state === "busy"}
          onClick={() => void toggle()}
        >
          {state === "busy" ? (
            <Loader2 className="animate-spin text-text-secondary" aria-hidden />
          ) : on ? (
            <Bell className="fill-primary text-accent-ink" aria-hidden />
          ) : (
            <BellOff className="text-text-secondary" aria-hidden />
          )}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{on ? "Push on" : "Push off"}</TooltipContent>
    </Tooltip>
  );
}
