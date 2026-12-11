"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { INSPECTOR_TABS, type InspectorTab } from "@/components/shell/inspector-tabs";

const STORAGE_KEY = "hermes.layout";

/**
 * Right inspector preference:
 * - "auto":   open when the session has inspector content, slim rail when empty
 * - "open":   user explicitly opened it — stays open (per-tab empty states)
 * - "closed": user explicitly collapsed it — stays a rail even with content
 */
export type RightMode = "auto" | "open" | "closed";

interface StoredLayout {
  leftCollapsed: boolean;
  rightMode: RightMode;
}

interface LayoutStateValue {
  leftCollapsed: boolean;
  rightMode: RightMode;
  /** Effective (rendered) state of the docked inspector. */
  rightCollapsed: boolean;
  inspectorTab: InspectorTab;
  setInspectorTab: (tab: InspectorTab) => void;
  /** Reported by the inspector: does the current session have any content? */
  setInspectorEmpty: (empty: boolean) => void;
  toggleLeft: () => void;
  /** Flip the EFFECTIVE state, recording an explicit open/closed preference. */
  toggleRight: () => void;
  /** Explicitly open the inspector on a given tab (rail icons). */
  openInspector: (tab: InspectorTab) => void;
}

const LayoutStateContext = createContext<LayoutStateValue>({
  leftCollapsed: false,
  rightMode: "auto",
  rightCollapsed: true,
  inspectorTab: INSPECTOR_TABS[0],
  setInspectorTab: () => {},
  setInspectorEmpty: () => {},
  toggleLeft: () => {},
  toggleRight: () => {},
  openInspector: () => {},
});

export function useLayoutState(): LayoutStateValue {
  return useContext(LayoutStateContext);
}

function readStored(): StoredLayout | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredLayout> & { rightCollapsed?: boolean };
    const rightMode: RightMode =
      parsed.rightMode === "open" || parsed.rightMode === "closed" || parsed.rightMode === "auto"
        ? parsed.rightMode
        : // Legacy boolean: an explicit collapse stays collapsed; otherwise auto.
          parsed.rightCollapsed === true
          ? "closed"
          : "auto";
    return { leftCollapsed: parsed.leftCollapsed === true, rightMode };
  } catch {
    return null;
  }
}

/**
 * Desktop layout preferences: which rails are collapsed. Persisted in
 * localStorage ("hermes.layout") and restored on reload. `[` toggles the
 * left rail, `]` the right inspector (ignored while typing in a field).
 */
export function LayoutStateProvider({ children }: { children: React.ReactNode }) {
  // SSR/hydration default: left expanded, right auto; stored values restore on mount.
  const [leftCollapsed, setLeftCollapsed] = useState(false);
  const [rightMode, setRightMode] = useState<RightMode>("auto");
  const [inspectorEmpty, setInspectorEmpty] = useState(true);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>(INSPECTOR_TABS[0]);
  const [hydrated, setHydrated] = useState(false);

  const rightCollapsed =
    rightMode === "closed" || (rightMode === "auto" && inspectorEmpty);

  // Refs so toggles/listeners never go stale between renders.
  const stateRef = useRef({ leftCollapsed, rightMode, rightCollapsed });
  useEffect(() => {
    stateRef.current = { leftCollapsed, rightMode, rightCollapsed };
  }, [leftCollapsed, rightMode, rightCollapsed]);

  useEffect(() => {
    const stored = readStored();
    if (stored) {
      setLeftCollapsed(stored.leftCollapsed);
      setRightMode(stored.rightMode);
    }
    setHydrated(true);
  }, []);

  const persist = useCallback((next: StoredLayout) => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Storage unavailable — prefs just won't persist.
    }
  }, []);

  const toggleLeft = useCallback(() => {
    if (!hydrated) return;
    const next = !stateRef.current.leftCollapsed;
    setLeftCollapsed(next);
    persist({ leftCollapsed: next, rightMode: stateRef.current.rightMode });
  }, [hydrated, persist]);

  const setRight = useCallback(
    (mode: RightMode) => {
      setRightMode(mode);
      persist({ leftCollapsed: stateRef.current.leftCollapsed, rightMode: mode });
    },
    [persist]
  );

  const toggleRight = useCallback(() => {
    if (!hydrated) return;
    setRight(stateRef.current.rightCollapsed ? "open" : "closed");
  }, [hydrated, setRight]);

  const openInspector = useCallback(
    (tab: InspectorTab) => {
      setInspectorTab(tab);
      if (hydrated) setRight("open");
    },
    [hydrated, setRight]
  );

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName;
      if (
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        tag === "SELECT" ||
        target?.isContentEditable
      ) {
        return;
      }
      if (event.key === "[") {
        event.preventDefault();
        toggleLeft();
      } else if (event.key === "]") {
        event.preventDefault();
        toggleRight();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [toggleLeft, toggleRight]);

  const value = useMemo(
    () => ({
      leftCollapsed,
      rightMode,
      rightCollapsed,
      inspectorTab,
      setInspectorTab,
      setInspectorEmpty,
      toggleLeft,
      toggleRight,
      openInspector,
    }),
    [leftCollapsed, rightMode, rightCollapsed, inspectorTab, toggleLeft, toggleRight, openInspector]
  );

  return <LayoutStateContext.Provider value={value}>{children}</LayoutStateContext.Provider>;
}
