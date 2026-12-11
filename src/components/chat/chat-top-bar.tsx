"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ArrowDownToLine, Bell, ChevronLeft, Ellipsis, FileDown, PanelRight, WifiOff, X, Zap } from "lucide-react";

import { sendTestNotification } from "@/lib/gateway/client";
import {
  BARGE_IN_PREF_EVENT,
  getBargeInEnabled,
  setBargeInEnabled,
} from "@/lib/voice/barge-pref";

import { MockSwitch, SwitchVisual } from "@/components/chat/mock-switch";
import { InspectorContent } from "@/components/shell/inspector";
import { useLayoutState } from "@/components/shell/layout-state";
import { PushToggle } from "@/components/chat/push-toggle";
import { useInstallPrompt } from "@/components/pwa/install-prompt";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import {
  Tooltip,
  Kbd,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "cn";

export interface ChatTopBarProps {
  title: string;
  /** 12px tertiary meta line under the title, e.g. "12 messages · last active 4m ago". */
  meta?: string;
  /** Class for the status dot, e.g. bg-status-connected. */
  dotClass?: string;
  /** "Simulate offline" toggle state (mock) / gateway state (live). */
  offline: boolean;
  onToggleOffline: (next: boolean) => void;
  /** Session id for the inspector content (mock id or real gateway id). */
  inspectorSessionId: string | null;
  /** Extra content for the mobile details sheet footer. */
  sheetFooter?: React.ReactNode;
  /** Toast sink for header actions (test notification result). */
  onNotice?: (message: string) => void;
  /** Download the transcript as Markdown; omit to hide the action. */
  onExport?: () => void;
  /**
   * Spoken-replies toggle. Lives here on mobile (<lg) — the composer's inline
   * row only fits attach + mic + send on a phone. Same state as the composer.
   */
  speech?: { enabled: boolean; busy: boolean; onToggle: () => void };
}

/**
 * Shared chat header: back link (<lg), status dot, title, mobile details
 * sheet + desktop overflow menu. YOLO lives in the sheet/menu, not the header.
 */
export function ChatTopBar({
  title,
  meta,
  dotClass = "bg-status-connected",
  offline,
  onToggleOffline,
  inspectorSessionId,
  sheetFooter,
  onNotice,
  onExport,
  speech,
}: ChatTopBarProps) {
  const [testing, setTesting] = useState(false);
  const { canInstall, promptInstall } = useInstallPrompt();
  /* YOLO (auto-approve tools): local UI state, same as the old header pill. */
  const [yolo, setYolo] = useState(false);
  /* Voice barge-in pref: same localStorage + change-event pattern as the
     voice-style row in the settings sheet, so live-chat-view's mic-lost
     auto-off is reflected here instantly. */
  const [bargeIn, setBargeInState] = useState(false);
  useEffect(() => {
    const sync = () => setBargeInState(getBargeInEnabled());
    sync();
    window.addEventListener(BARGE_IN_PREF_EVENT, sync);
    return () => window.removeEventListener(BARGE_IN_PREF_EVENT, sync);
  }, []);

  const testNotify = async () => {
    if (testing) return;
    setTesting(true);
    const result = await sendTestNotification();
    setTesting(false);
    onNotice?.(result.ok ? "Test notification sent" : `Notification failed: ${result.reason}`);
  };
  const { rightCollapsed, toggleRight } = useLayoutState();
  return (
    <header data-pixel="bar" className="pt-safe flex min-h-14 shrink-0 items-center gap-2 border-b border-border px-4 sm:gap-3 lg:h-14 lg:px-6 lg:pt-0">
      <Link
        href="/"
        aria-label="Back to sessions"
        className="touch-hit -ml-1.5 shrink-0 rounded-md p-1 lg:hidden"
      >
        <ChevronLeft className="size-[22px] text-text-secondary" aria-hidden />
      </Link>
      <div className="flex min-w-0 flex-1 items-center gap-2.5">
        <span aria-hidden className={cn("size-2 shrink-0 rounded-full", dotClass)} />
        <div className="flex min-w-0 flex-col">
          <h1 data-pixel="title" className="truncate text-base leading-tight font-semibold text-text-primary">{title}</h1>
          {meta && (
            <p className="truncate text-xs leading-tight text-text-tertiary">{meta}</p>
          )}
        </div>
      </div>
      {/* Push lives in the details sheet on mobile — the header keeps the
          title readable (back · title · ⋯). */}
      <div className="hidden lg:flex">
        <PushToggle onNotice={onNotice} />
      </div>

      {/* Desktop: inspector collapse toggle, next to push with a 12px gap. */}
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={
              rightCollapsed ? "Show inspector" : "Hide inspector"
            }
            aria-pressed={rightCollapsed}
            onClick={toggleRight}
            className="hidden lg:inline-flex"
          >
            <PanelRight className="text-text-secondary" />
          </Button>
        </TooltipTrigger>
        <TooltipContent>
          {rightCollapsed ? "Show inspector" : "Hide inspector"} <Kbd>]</Kbd>
        </TooltipContent>
      </Tooltip>

      {/* Mobile: session details in a sheet */}
      <Sheet>
        <SheetTrigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Session details"
            className="lg:hidden"
          >
            <Ellipsis className="text-text-secondary" />
          </Button>
        </SheetTrigger>
        <SheetContent
          side="right"
          showCloseButton={false}
          className="flex w-full max-w-none flex-col gap-0 border-border bg-surface-1 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] data-[side=right]:w-full sm:max-w-[380px] data-[side=right]:sm:max-w-[380px]"
        >
          {/* Title + explicit close in one row: the stock absolute X used to
              overlap the title (it read as "…dan p.x"). */}
          <SheetHeader className="flex-row items-center gap-2 border-b border-border py-2.5 pr-2 pl-4">
            <SheetTitle className="min-w-0 flex-1 truncate text-[15px] font-semibold text-text-primary">
              {title}
            </SheetTitle>
            <SheetClose asChild>
              <Button variant="ghost" size="icon-sm" aria-label="Close" className="shrink-0">
                <X className="text-text-secondary" aria-hidden />
              </Button>
            </SheetClose>
          </SheetHeader>
          <InspectorContent sessionId={offline ? null : inspectorSessionId} />
          {/* px-2 + button px-2 = 16px: icons line up with header/tab/content px-4. */}
          <div className="shrink-0 border-t border-border px-2 py-2">
            <MockSwitch
              checked={yolo}
              onChange={setYolo}
              label="YOLO (setujui alat otomatis)"
              className="h-11 w-full px-2"
            />
            {speech && (
              <MockSwitch
                checked={speech.enabled}
                onChange={() => speech.onToggle()}
                label="Suara balasan"
                className="h-11 w-full px-2"
              />
            )}
            {speech && (
              <MockSwitch
                checked={bargeIn}
                onChange={(next) => setBargeInEnabled(next)}
                label="Barge-in suara"
                className="h-11 w-full px-2"
              />
            )}
            <div className="flex h-11 items-center gap-2 pr-0.5 pl-8 text-sm font-medium text-text-secondary">
              <span className="min-w-0 flex-1 truncate">Push notifications</span>
              <PushToggle onNotice={onNotice} />
            </div>
            {canInstall && (
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  promptInstall();
                }}
                className="h-11 w-full justify-start gap-2 px-2 text-accent-ink"
              >
                <ArrowDownToLine aria-hidden />
                Install app
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              disabled={testing}
              onClick={() => void testNotify()}
              className="h-11 w-full justify-start gap-2 px-2 text-text-secondary"
            >
              <Bell aria-hidden />
              {testing ? "Sending…" : "Send test notification"}
            </Button>
            {onExport && (
              <Button
                type="button"
                variant="ghost"
                onClick={onExport}
                className="h-11 w-full justify-start gap-2 px-2 text-text-secondary"
              >
                <FileDown aria-hidden />
                Export as Markdown
              </Button>
            )}
          </div>
          {sheetFooter ?? (
            <div className="shrink-0 border-t border-border px-3 py-2">
              <MockSwitch
                checked={offline}
                onChange={onToggleOffline}
                label="Simulate offline"
                className="w-full"
              />
            </div>
          )}
        </SheetContent>
      </Sheet>

      {/* Desktop: overflow menu */}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Session options"
            className="hidden lg:inline-flex"
          >
            <Ellipsis className="text-text-secondary" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-72">
          <DropdownMenuItem
            onSelect={(event) => {
              event.preventDefault();
              onToggleOffline(!offline);
            }}
          >
            <WifiOff aria-hidden />
            <span className="flex-1">Simulate offline</span>
            <SwitchVisual checked={offline} />
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={(event) => {
              event.preventDefault();
              setYolo((v) => !v);
            }}
          >
            <Zap aria-hidden />
            <span className="flex-1">YOLO (setujui alat otomatis)</span>
            <SwitchVisual checked={yolo} />
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          {canInstall && (
            <DropdownMenuItem
              onSelect={() => {
                promptInstall();
              }}
            >
              <ArrowDownToLine aria-hidden />
              Install app
            </DropdownMenuItem>
          )}
          <DropdownMenuItem
            disabled={testing}
            onSelect={() => void testNotify()}
          >
            <Bell aria-hidden />
            Send test notification
          </DropdownMenuItem>
          {onExport && (
            <DropdownMenuItem onSelect={onExport}>
              <FileDown aria-hidden />
              Export as Markdown
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </header>
  );
}
