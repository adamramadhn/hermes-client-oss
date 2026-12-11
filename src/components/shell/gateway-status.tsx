"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";

import { fetchProxyHealth, type GatewayHealthInfo } from "@/lib/gateway/client";
import { Toast } from "@/components/chat/toast";
import { useOnResume, useVisibleInterval } from "@/hooks/use-resume";

const POLL_MS = 10_000;

export interface GatewayStatusValue {
  /** Live gateway connection, from the health probe. */
  connected: boolean;
  health: GatewayHealthInfo | null;
  /** Toast helper so other components can reuse the same sink. */
  showToast: (message: string) => void;
}

const GatewayStatusContext = createContext<GatewayStatusValue>({
  connected: false,
  health: null,
  showToast: () => {},
});

export function useGatewayStatus(): GatewayStatusValue {
  return useContext(GatewayStatusContext);
}

/**
 * Polls the gateway proxy health and owns the connection toast transitions.
 * Mounted once in the shell layout.
 */
export function GatewayStatusProvider({ children }: { children: React.ReactNode }) {
  const [connected, setConnected] = useState(false);
  const [health, setHealth] = useState<GatewayHealthInfo | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const wasConnected = useRef<boolean | null>(null);

  const showToast = useCallback((message: string) => setToast(message), []);

  const alive = useRef(true);
  const poll = useCallback(async () => {
    const info = await fetchProxyHealth();
    if (!alive.current) return;
    setHealth(info);
    setConnected(info.ok);
    const previous = wasConnected.current;
    wasConnected.current = info.ok;
    if (previous !== null && previous !== info.ok) {
      setToast(info.ok ? "Gateway connected" : "Gateway disconnected");
    }
  }, []);

  useEffect(() => {
    alive.current = true;
    void poll();
    return () => {
      alive.current = false;
    };
  }, [poll]);
  // Visible-only polling; a resume re-probes at once instead of waiting.
  useVisibleInterval(() => void poll(), POLL_MS);
  useOnResume(() => void poll());

  return (
    <GatewayStatusContext.Provider value={{ connected, health, showToast }}>
      {children}
      <Toast message={toast} onDone={() => setToast(null)} />
    </GatewayStatusContext.Provider>
  );
}
