"use client";

import { usePathname } from "next/navigation";
import { useMemo, useRef, useState, useEffect } from "react";
import { Search, Settings2, Star, X } from "lucide-react";

import { useGatewaySessions } from "@/hooks/use-gateway-sessions";
import { SessionRow } from "@/components/shell/session-row";
import { ContentSearchResults } from "@/components/shell/content-search-results";
import { DemoDataNotice } from "@/components/shell/gateway-row";
import { useGatewayStatus } from "@/components/shell/gateway-status";
import { SettingsSheet } from "@/components/shell/settings-sheet";
import { AppIcon } from "@/components/theme/app-icon";
import { ScrollArea } from "@/components/ui/scroll-area";
import { HomeHero } from "@/components/home/home-hero";
import { useHomeClock, useIsDesktop } from "@/components/home/use-home-clock";
import { groupSessions, localizeSession } from "@/lib/home/summary";
import { deriveHomeLists } from "@/lib/home/session-prefs";
import { useSessionPrefs } from "@/hooks/use-session-prefs";
import { PinnedSection } from "@/components/home/pinned-sessions";
import { LedgerHomeChip, SeneschalHomeLink } from "@/components/ledger/ledger-chip";
import type { PwaSession } from "@/lib/gateway/types";
import { ATTENTION_FRAME } from "@/components/home/home-hero";
import { cn } from "cn";

/**
 * SessionRow pads its text `pl-3 pr-2.5`; the list wrapper bleeds out by the
 * same amount so row TEXT sits on the 20px content gutter while the hover
 * surface extends past it. Labels inside the bleed re-pad with pl-3/pr-2.5.
 */
const ROW_BLEED = "-ml-3 -mr-2.5";
/** Attention frame: ROW_BLEED + the frame's 2px border (px-0.5 inside). */
const FRAME_BLEED = "-ml-3.5 -mr-3";

/**
 * Mobile (<lg) homescreen — the root route: time-of-day hero (mascot + 3
 * stat cards), "Disematkan", "Perlu perhatian" and the day-grouped session
 * list (REAL gateway sessions with mock fallback). Search hides the hero and
 * filters a flat list inline; the star toggles the Favorit filter (works
 * with or without search); either filter hides the sections. The gear
 * opens the app settings sheet. Copy: Indonesian.
 */
export function SessionsList() {
  const pathname = usePathname();
  const { connected } = useGatewayStatus();
  const { sessions, source } = useGatewaySessions();
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [favoriteOnly, setFavoriteOnly] = useState(false);
  const prefs = useSessionPrefs();
  const searchRef = useRef<HTMLInputElement>(null);
  const now = useHomeClock();
  // The hero mounts only below lg: this list stays mounted (CSS-hidden) on
  // desktop, where the page's center column owns the single hero canvas.
  const isDesktop = useIsDesktop();

  useEffect(() => {
    if (searchOpen) searchRef.current?.focus();
  }, [searchOpen]);

  const localized = useMemo(() => sessions.map((s) => localizeSession(s, now)), [sessions, now]);
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return localized;
    return localized.filter(
      (s) => s.title.toLowerCase().includes(q) || s.preview.toLowerCase().includes(q)
    );
  }, [localized, query]);
  const browsing = !searchOpen && !favoriteOnly && source !== "loading";
  // Dedupe across sections (Disematkan > Perlu perhatian > day list): a
  // session is shown once. Deleted pins/favorites are skipped silently.
  const { pinned, attention, listed, favoriteCount } = useMemo(
    () =>
      deriveHomeLists({
        sessions: localized,
        filtered,
        pinned: prefs.pinned,
        favorites: prefs.favorites,
        browsing,
        live: source === "live",
        favoriteOnly,
      }),
    [localized, filtered, prefs.pinned, prefs.favorites, browsing, source, favoriteOnly]
  );
  // The star shows once a favorite exists (or while the filter is on, so it
  // can always be switched off).
  const showFavoriteToggle = favoriteOnly || favoriteCount > 0;
  const favoriteToggle = showFavoriteToggle && (
    <button
      type="button"
      aria-label="Filter favorit"
      aria-pressed={favoriteOnly}
      onClick={() => setFavoriteOnly((v) => !v)}
      className={cn(
        "flex size-11 shrink-0 items-center justify-center rounded-[10px] hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-ring outline-none",
        favoriteOnly ? "bg-surface-2 text-accent-ink" : "text-text-secondary"
      )}
    >
      <AppIcon icon={Star} pixel="star" className={cn("size-5", favoriteOnly && "fill-current")} />
    </button>
  );
  const groups = useMemo(
    () => (browsing && now !== null ? groupSessions(listed, now) : null),
    [browsing, now, listed]
  );
  const renderRow = (session: PwaSession) => (
    <SessionRow
      key={session.id}
      session={session}
      active={pathname === `/s/${session.id}`}
      manageable={source === "live"}
      lang="id"
    />
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col lg:hidden">
      {/* Fixed 56px row: opening search swaps content without shifting the list. */}
      <header className="pt-safe shrink-0 px-5 pb-2">
        <div className="flex h-14 items-center justify-between gap-2">
        {searchOpen ? (
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <input
              ref={searchRef}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  setQuery("");
                  setSearchOpen(false);
                }
              }}
              placeholder="Cari sesi…"
              aria-label="Cari sesi"
              type="search"
              enterKeyHint="search"
              className="h-11 min-w-0 flex-1 rounded-[10px] border border-border bg-surface-2 px-3 text-base text-text-primary outline-none placeholder:text-text-tertiary focus-visible:border-accent-brand/60 [&::-webkit-search-cancel-button]:hidden"
            />
            {favoriteToggle}
            <button
              type="button"
              aria-label="Tutup pencarian"
              onClick={() => {
                setQuery("");
                setSearchOpen(false);
              }}
              className="-mr-2 flex size-11 shrink-0 items-center justify-center rounded-[10px] text-text-secondary hover:bg-surface-2"
            >
              <AppIcon icon={X} pixel="close" className="size-5" />
            </button>
          </div>
        ) : (
          <>
            {/* Brand wordmark, same as the desktop rail header — the hero
                greeting below carries the big heading (agent-app pattern:
                ChatGPT/Claude show the product, not a "Sessions" title). */}
            <h1 className="flex min-w-0 items-center gap-2">
              <span className="flex size-6 shrink-0 items-center justify-center overflow-hidden rounded-[6px]">
                {/* eslint-disable-next-line @next/next/no-img-element -- static app icon */}
                <img src="/icons/app-icon-v2.png" alt="" aria-hidden className="size-6" />
              </span>
              <span data-pixel="title" className="text-[17px] font-semibold text-text-primary">Hermes</span>
            </h1>
            <div className="-mr-2 flex items-center">
              {favoriteToggle}
              <button
                type="button"
                aria-label="Cari sesi"
                onClick={() => setSearchOpen(true)}
                className="flex size-11 items-center justify-center rounded-[10px] hover:bg-surface-2"
              >
                <AppIcon icon={Search} pixel="search" className="size-5 text-text-secondary" />
              </button>
              <button
                type="button"
                aria-label="Pengaturan"
                onClick={() => setSettingsOpen(true)}
                className="flex size-11 items-center justify-center rounded-[10px] hover:bg-surface-2"
              >
                <AppIcon icon={Settings2} pixel="settings" className="size-5 text-text-secondary" />
              </button>
            </div>
          </>
        )}
        </div>
      </header>

      <ScrollArea className="min-h-0 flex-1 [&_[data-slot=scroll-area-viewport]]:overscroll-contain">
        {/* ONE horizontal grid: every block's CONTENT starts at the 20px
            gutter (= header + footer px-5). Rows bleed out by exactly their
            own padding (ROW_BLEED) so row text sits on the gutter too. */}
        <div className="flex flex-col px-5 pb-4">
          {!searchOpen && isDesktop === false && (
            <div className="pt-1 pb-3">
              <HomeHero variant="mobile" sessions={sessions} source={source} now={now} />
            </div>
          )}
          {!searchOpen && !favoriteOnly && (
            <>
              <LedgerHomeChip enabled={isDesktop === false} className="mb-2" />
              <SeneschalHomeLink className="mb-3" />
            </>
          )}
          {source === "mock" && <DemoDataNotice lang="id" className="mx-0" />}
          {favoriteOnly && (
            <p data-pixel="label" className="pt-1 pb-1 text-[11px] font-semibold tracking-wide text-accent-ink uppercase">
              Favorit
            </p>
          )}
          {pinned.length > 0 && <PinnedSection sessions={pinned} className={cn("mb-2", ROW_BLEED)} />}
          {attention.length > 0 && (
            <section aria-label="Perlu perhatian" className="mb-2">
              {/* Pixel frame around the block only — the rows inside stay
                  plain (work-tool legibility). The frame juts out by
                  border + row padding so the row text inside lines up with
                  the list rows below. */}
              <div className={cn("pixel-frame flex flex-col gap-0.5 px-0.5 py-1", FRAME_BLEED, ATTENTION_FRAME)}>
                <h2 data-pixel="label" className="pt-1 pr-2.5 pb-1 pl-3 text-[11px] font-semibold tracking-wide text-status-approval uppercase">
                  Perlu perhatian
                </h2>
                {attention.map(renderRow)}
              </div>
            </section>
          )}
          <div className={cn("mt-1 flex flex-col gap-0.5", ROW_BLEED)}>
            {source === "loading" ? (
              <div className="flex flex-col gap-2 pt-2" aria-hidden>
                {[0, 1, 2, 3].map((row) => (
                  <div key={row} className="flex flex-col gap-1.5 rounded-[10px] bg-surface-2/50 p-3">
                    <div className="h-3.5 w-2/3 animate-pulse rounded bg-surface-3" />
                    <div className="h-3 w-full animate-pulse rounded bg-surface-3/70" />
                    <div className="h-[2px] w-1/2 animate-pulse rounded bg-surface-3/50" />
                  </div>
                ))}
              </div>
            ) : favoriteOnly && listed.length === 0 ? (
              <p className="py-4 pr-2.5 pl-3 text-[13px] text-text-tertiary">
                {query
                  ? `Tidak ada sesi favorit yang cocok dengan “${query}”.`
                  : "Belum ada sesi favorit. Tandai lewat menu ⋯ pada baris sesi."}
              </p>
            ) : filtered.length === 0 ? (
              <p className="py-4 pr-2.5 pl-3 text-[13px] text-text-tertiary">
                {query
                  ? `Tidak ada sesi yang cocok dengan “${query}”.`
                  : "Belum ada sesi. Ketuk Sesi baru untuk memulai."}
              </p>
            ) : groups ? (
              groups.map((group) => (
                <section key={group.group} aria-label={group.label} className="flex flex-col gap-0.5">
                  <h2 data-pixel="label" className="pt-3 pr-2.5 pb-1 pl-3 text-[11px] font-semibold tracking-wide text-text-tertiary uppercase">
                    {group.label}
                  </h2>
                  {group.sessions.map(renderRow)}
                </section>
              ))
            ) : (
              listed.map(renderRow)
            )}
          </div>
          {source === "live" && <ContentSearchResults query={query} className="-mx-2" />}
        </div>
      </ScrollArea>

      <SettingsSheet open={settingsOpen} onOpenChange={setSettingsOpen} connected={connected} />
    </div>
  );
}
