/**
 * SERVER-ONLY singletons for the widget routes: per-endpoint rate limiters
 * that survive module re-evaluation (globalThis), and the real deps.
 */
import { runControl } from "@/lib/gateway/control";
import { readWidgetToken } from "@/lib/widget/auth";
import { collectWidgetSummary, invalidateWidgetSummary } from "@/lib/widget/collect";
import { notifyWidgetSubscribers, onWidgetChange } from "@/lib/widget/events-bus";
import { createWidgetEventHub, type WidgetEventHub } from "@/lib/widget/events-server";
import { createRateLimiter, WIDGET_RATE_LIMIT, WIDGET_RATE_WINDOW_MS, type RateLimiter } from "@/lib/widget/rate-limit";

const store = globalThis as typeof globalThis & {
  __hermesWidgetLimiters?: Record<string, RateLimiter>;
  __hermesWidgetHub?: WidgetEventHub;
};

function limiter(name: "summary" | "action"): RateLimiter {
  store.__hermesWidgetLimiters ??= {};
  store.__hermesWidgetLimiters[name] ??= createRateLimiter(WIDGET_RATE_LIMIT, WIDGET_RATE_WINDOW_MS);
  return store.__hermesWidgetLimiters[name];
}

export function summaryDeps() {
  return { readToken: () => readWidgetToken(), limiter: limiter("summary"), collect: collectWidgetSummary };
}

export function actionDeps() {
  return {
    readToken: () => readWidgetToken(),
    limiter: limiter("action"),
    runControl,
    onDone: () => {
      invalidateWidgetSummary();
      notifyWidgetSubscribers();
    },
  };
}

/** SSE hub singleton, fed by the change bus (gateway activity tracker + actions). */
function eventHub(): WidgetEventHub {
  if (!store.__hermesWidgetHub) {
    const hub = createWidgetEventHub({ collect: collectWidgetSummary, invalidate: invalidateWidgetSummary });
    onWidgetChange(() => hub.notify());
    store.__hermesWidgetHub = hub;
  }
  return store.__hermesWidgetHub;
}

export function eventsDeps() {
  return { readToken: () => readWidgetToken(), hub: eventHub() };
}
