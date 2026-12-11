"use client";

import { usePathname } from "next/navigation";
import { useMemo } from "react";
import { Plus } from "lucide-react";

import { Toast } from "@/components/chat/toast";
import { AppIcon } from "@/components/theme/app-icon";
import { ATTENTION_FRAME, HomeHero } from "@/components/home/home-hero";
import { useHomeClock, useIsDesktop } from "@/components/home/use-home-clock";
import { SessionRow } from "@/components/shell/session-row";
import { SessionsList } from "@/components/shell/sessions-list";
import { Button } from "@/components/ui/button";
import { useGatewaySessions } from "@/hooks/use-gateway-sessions";
import { useNewSession } from "@/hooks/use-new-session";
import { localizeSession } from "@/lib/home/summary";
import { deriveHomeLists, favoriteSessions, withoutIds } from "@/lib/home/session-prefs";
import { useSessionPrefs } from "@/hooks/use-session-prefs";
import { FavoriteChips, PinnedSection } from "@/components/home/pinned-sessions";
import { LedgerHomeChip } from "@/components/ledger/ledger-chip";
import { cn } from "cn";

/**
 * Root route (beranda). Mobile (<lg): hero + sessions list + "Sesi baru"
 * footer. Desktop (>=lg): the rail lists sessions, so the center column is
 * the large hero + "Disematkan" + "Perlu perhatian" + Favorit chips + one
 * primary action. Exactly one hero
 * (one animated mascot canvas) is mounted, picked by useIsDesktop.
 */
export default function HomePage() {
  const { creating, start, toast, clearToast } = useNewSession();
  const isDesktop = useIsDesktop();

  return (
    <>
      {/* Mobile beranda */}
      <div className="latar-beranda flex min-h-0 flex-1 flex-col lg:hidden">
        <SessionsList />
        <footer className="shrink-0 px-5 pt-3 pb-safe touch-manipulation overscroll-contain">
          <Button
            disabled={creating}
            onClick={() => void start()}
            className="h-12 w-full gap-2 rounded-[12px] bg-primary text-[15px] font-semibold text-on-accent hover:bg-accent-hover touch-manipulation"
            aria-label="Sesi baru"
            data-pixel="button"
          >
            <AppIcon icon={Plus} pixel="plus" />
            {creating ? "Membuat…" : "Sesi baru"}
          </Button>
        </footer>
      </div>

      {/* Desktop beranda (center column) */}
      <div className="latar-beranda hidden h-full min-h-0 min-w-0 flex-1 flex-col overflow-y-auto lg:flex">
        {isDesktop === true && (
          <DesktopHome creating={creating} onStart={() => void start()} />
        )}
      </div>

      <Toast message={toast} onDone={clearToast} />
    </>
  );
}

function DesktopHome({ creating, onStart }: { creating: boolean; onStart: () => void }) {
  const pathname = usePathname();
  const { sessions, source } = useGatewaySessions();
  const now = useHomeClock();
  const prefs = useSessionPrefs();
  const { pinned, attention, favorites } = useMemo(() => {
    const localized = sessions.map((s) => localizeSession(s, now));
    const lists = deriveHomeLists({
      sessions: localized,
      filtered: localized,
      pinned: prefs.pinned,
      favorites: prefs.favorites,
      browsing: true,
      live: source === "live",
      favoriteOnly: false,
    });
    // Chips = favorites not already shown as a row above (pinned wins).
    const shownIds = [...lists.pinned, ...lists.attention].map((s) => s.id);
    const favorites = source === "live" ? withoutIds(favoriteSessions(localized, prefs.favorites), shownIds) : [];
    return { pinned: lists.pinned, attention: lists.attention, favorites };
  }, [sessions, now, prefs.pinned, prefs.favorites, source]);

  return (
    <div className="mx-auto flex w-full max-w-[40rem] flex-col gap-6 px-8 py-10 my-auto">
      <HomeHero variant="desktop" sessions={sessions} source={source} now={now} />
      <LedgerHomeChip enabled />
      {pinned.length > 0 && <PinnedSection sessions={pinned} size="rail" className="px-1.5" />}
      {attention.length > 0 && (
        <section aria-label="Perlu perhatian" className={cn("pixel-frame flex flex-col gap-0.5 p-1.5", ATTENTION_FRAME)}>
          <h2 data-pixel="label" className="px-3 pt-1 pb-1 text-[11px] font-semibold tracking-wide text-status-approval uppercase">
            Perlu perhatian
          </h2>
          {attention.map((session) => (
            <SessionRow
              key={session.id}
              session={session}
              size="rail"
              active={pathname === `/s/${session.id}`}
              manageable
              lang="id"
            />
          ))}
        </section>
      )}
      <FavoriteChips sessions={favorites} />
      <div className="flex flex-col items-center gap-2">
        <Button
          disabled={creating}
          onClick={onStart}
          className="h-10 gap-1.5 rounded-[10px] px-4 text-[14px] font-semibold text-on-accent hover:bg-accent-hover"
          data-pixel="button"
        >
          <AppIcon icon={Plus} pixel="plus" />
          {creating ? "Membuat…" : "Sesi baru"}
        </Button>
        <p className="text-[12px] text-text-tertiary">Atau pilih sesi dari panel kiri.</p>
      </div>
    </div>
  );
}
