"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useMemo, useRef, useState, useEffect } from "react";
import { PanelLeft, Plus, Search, Settings2, X } from "lucide-react";

import { useGatewaySessions } from "@/hooks/use-gateway-sessions";
import { useNewSession } from "@/hooks/use-new-session";
import { SessionRow } from "@/components/shell/session-row";
import { ContentSearchResults } from "@/components/shell/content-search-results";
import { DemoDataNotice } from "@/components/shell/gateway-row";
import { useGatewayStatus } from "@/components/shell/gateway-status";
import { SettingsSheet } from "@/components/shell/settings-sheet";
import { AppIcon } from "@/components/theme/app-icon";
import { Toast } from "@/components/chat/toast";
import { useIsDesktop } from "@/components/home/use-home-clock";
import { LedgerRailLink, SeneschalRailLink } from "@/components/ledger/ledger-chip";
import { useLayoutState } from "@/components/shell/layout-state";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import {
  Tooltip,
  Kbd,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";

/**
 * Desktop (>=lg) session rail: brand, session list (with inline client-side
 * inline client-side search), footer.
 */
export function SessionRail() {
  const pathname = usePathname();
  const { connected } = useGatewayStatus();
  const { sessions, source } = useGatewaySessions();
  const { leftCollapsed, toggleLeft } = useLayoutState();
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const {
    creating,
    start: startSession,
    toast,
    clearToast,
  } = useNewSession();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  // Rail tersembunyi (CSS) di mobile: ringkasan ledger hanya dipoll di desktop.
  const isDesktop = useIsDesktop();

  useEffect(() => {
    if (searchOpen) searchRef.current?.focus();
  }, [searchOpen]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return sessions;
    return sessions.filter(
      (s) =>
        s.title.toLowerCase().includes(q) || s.preview.toLowerCase().includes(q)
    );
  }, [sessions, query]);

  // Collapsed: slim 40px rail with the logo + expand button.
  if (leftCollapsed) {
    return (
      <aside
        aria-label="Sessions rail (collapsed)"
        className="hidden h-dvh w-10 shrink-0 flex-col items-center gap-3 border-r border-border bg-surface-1 pt-[15px] lg:flex"
      >
        <Link
          href="/"
          aria-label="Hermes home"
          className="flex size-[26px] items-center justify-center overflow-hidden rounded-[7px]"
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/icons/app-icon-v2.png" alt="" className="size-[26px]" aria-hidden />
        </Link>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Show sidebar"
              onClick={toggleLeft}
            >
              <AppIcon icon={PanelLeft} pixel="panel" className="text-text-secondary" />
            </Button>
          </TooltipTrigger>
          <TooltipContent>
            Show sidebar <Kbd>[</Kbd>
          </TooltipContent>
        </Tooltip>
      </aside>
    );
  }

  return (
    <aside
      aria-label="Sessions rail"
      className="hidden h-dvh w-[280px] shrink-0 flex-col border-r border-border bg-surface-1 lg:flex"
    >
      {/* Rail header */}
      {/* 56px: shares one header line with the chat bar and inspector tabs. */}
      <div data-pixel="bar" className="flex h-14 shrink-0 items-center justify-between border-b border-border pr-3 pl-4">
        <Link href="/" className="flex items-center gap-2" aria-label="Hermes home">
          <span className="flex size-[22px] items-center justify-center overflow-hidden rounded-[6px]">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/icons/app-icon-v2.png" alt="" className="size-[22px]" aria-hidden />
          </span>
          <span data-pixel="title" className="text-[15px] font-semibold text-text-primary">Hermes</span>
        </Link>
        <div className="flex items-center gap-1">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Hide sidebar"
                onClick={toggleLeft}
              >
                <AppIcon icon={PanelLeft} pixel="panel" className="text-text-secondary" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              Hide sidebar <Kbd>[</Kbd>
            </TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={searchOpen ? "Close search" : "Search sessions"}
                onClick={() => {
                  setSearchOpen((v) => !v);
                  setQuery("");
                }}
              >
                {searchOpen ? (
                  <AppIcon icon={X} pixel="close" className="text-text-secondary" />
                ) : (
                  <AppIcon icon={Search} pixel="search" className="text-text-secondary" />
                )}
              </Button>
            </TooltipTrigger>
            <TooltipContent>{searchOpen ? "Close search" : "Search"}</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                size="icon-sm"
                disabled={creating}
                onClick={() => void startSession()}
                className="rounded-[7px] bg-primary text-on-accent hover:bg-accent-hover"
                aria-label="New session"
                data-pixel="button"
              >
                <AppIcon icon={Plus} pixel="plus" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              New session
            </TooltipContent>
          </Tooltip>
        </div>
      </div>

      {/* Inline search filter */}
      {searchOpen && (
        <div className="px-3 pt-3">
          <input
            ref={searchRef}
            type="text"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Filter sessions…"
            aria-label="Filter sessions"
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                setQuery("");
                setSearchOpen(false);
              }
            }}
            className="h-8 w-full rounded-lg border border-border-strong bg-canvas px-2.5 text-[13px] text-text-primary outline-none placeholder:text-text-tertiary focus-visible:border-accent-brand/60"
          />
        </div>
      )}

      {/* Rail list */}
      <div className="relative min-h-0 flex-1">
        <ScrollArea className="h-full [&_[data-slot=scroll-area-viewport]]:overscroll-contain">
          <div className="flex flex-col px-2 pt-2 pb-4">
            {source === "mock" && <DemoDataNotice className="mx-0" />}
            <div className="mt-1 flex flex-col gap-0.5 pl-2.5">
              {source === "loading" ? (
                <RailSkeleton />
              ) : filtered.length === 0 ? (
                <p className="px-2 py-3 text-[13px] text-text-tertiary">
                  {query.trim()
                    ? `No sessions match “${query.trim()}”`
                    : "No sessions yet. Start one with the + button."}
                </p>
              ) : (
                filtered.map((session) => (
                  <SessionRow
                    key={session.id}
                    session={session}
                    size="rail"
                    active={pathname === `/s/${session.id}`}
                    manageable={source === "live"}
                  />
                ))
              )}
            </div>
          {source === "live" && <ContentSearchResults query={query} className="pl-2.5" />}
          </div>
        </ScrollArea>
      </div>

      {/* Rail footer */}
      <Separator />
      <LedgerRailLink enabled={isDesktop === true} />
      <SeneschalRailLink />
      <Separator />
      <button
        type="button"
        onClick={() => setSettingsOpen(true)}
        aria-label="Open settings"
        className="flex h-[52px] shrink-0 items-center gap-2.5 px-4 text-left outline-none transition-colors hover:bg-surface-2/60 focus-visible:bg-surface-2"
      >
        <Avatar className="size-[26px]">
          <AvatarFallback className="bg-surface-3 text-[11px] font-semibold text-text-primary">
            A
          </AvatarFallback>
        </Avatar>
        <span className="min-w-0 flex-1 truncate text-[13px] text-text-secondary">
          Settings
        </span>
        <AppIcon icon={Settings2} pixel="settings" className="size-4 shrink-0 text-text-tertiary" />
      </button>
      <SettingsSheet open={settingsOpen} onOpenChange={setSettingsOpen} connected={connected} />
      <Toast message={toast} onDone={clearToast} />
    </aside>
  );
}

function RailSkeleton() {
  return (
    <div className="flex flex-col gap-2 px-2 pt-2" aria-hidden>
      {[0, 1, 2].map((row) => (
        <div key={row} className="flex flex-col gap-1.5 rounded-[10px] p-2.5">
          <div className="h-3.5 w-2/3 animate-pulse rounded bg-surface-3" />
          <div className="h-3 w-full animate-pulse rounded bg-surface-3/70" />
        </div>
      ))}
    </div>
  );
}
