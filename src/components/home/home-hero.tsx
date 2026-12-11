"use client";

import { useEffect, useState } from "react";

import { MascotCat } from "@/components/mascot/mascot-cat";
import { useOnResume } from "@/hooks/use-resume";
import { CLOUD, MOON, STARS, SUN, skyColors, skyScene, type DayPeriod } from "@/lib/home/sky";
import {
  HERO_REGREET_HIDDEN_MS,
  HERO_SAPA_MS,
  dayPeriod,
  formatTanggal,
  greetingFor,
  heroMascotState,
  homeStats,
  type HomeSession,
  type HomeSource,
  type HomeStat,
} from "@/lib/home/summary";
import { PixelSprite } from "@/components/home/pixel-sprite";
import { cn } from "cn";

/** Sky per period from tokens (globals.css): low-saturation darks in Gelap,
    bright banded 8-bit skies in Terang — the greeting text tokens flip with
    them, so it stays readable in both. */
const SKY_BG: Record<DayPeriod, string> = {
  pagi: "var(--sky-pagi)",
  siang: "var(--sky-siang)",
  sore: "var(--sky-sore)",
  malam: "var(--sky-malam)",
};

/** Sun height tracks the period (low at pagi/sore, high at siang). */
const SUN_POS: Record<DayPeriod, string> = {
  pagi: "top-7 right-5",
  siang: "top-3 right-4",
  sore: "top-8 right-6",
  malam: "top-3 right-4",
};

/** Amber pixel frame for the "Perlu perhatian" block (mobile + desktop). */
export const ATTENTION_FRAME =
  "[--pf-border:color-mix(in_srgb,var(--status-approval)_45%,transparent)] [--pf-fill:var(--canvas)]";

const STAT_TONE: Record<NonNullable<HomeStat["tone"]>, string> = {
  neutral: "text-text-tertiary",
  approval: "text-status-approval",
  working: "text-status-working",
};

/** sapa for one loop on mount, and again after a long background stretch. */
function useHeroFresh(): boolean {
  const [freshAt, setFreshAt] = useState<number>(0);
  const [fresh, setFresh] = useState(true);
  useEffect(() => {
    setFresh(true);
    const timer = window.setTimeout(() => setFresh(false), HERO_SAPA_MS);
    return () => window.clearTimeout(timer);
  }, [freshAt]);
  useOnResume((info) => {
    if (info.hiddenMs >= HERO_REGREET_HIDDEN_MS) setFreshAt(Date.now());
  }, 0);
  return fresh;
}

/**
 * Homescreen hero: a pixel sky for the time of day, the mascot sitting on the
 * ground line, greeting + date, and three stat cards. `mobile` is capped
 * (160px scene, 128px on short screens) so the session list stays above the
 * fold; `desktop` is the large version for the empty center column.
 * Mount only ONE instance per page (one animated canvas) — see useIsDesktop.
 */
export function HomeHero({
  variant,
  sessions,
  source,
  now,
}: {
  variant: "mobile" | "desktop";
  sessions: readonly HomeSession[];
  source: HomeSource;
  /** null until mounted (SSR-safe): renders a same-size neutral shell. */
  now: number | null;
}) {
  const fresh = useHeroFresh();
  const desktop = variant === "desktop";
  const period = now === null ? null : dayPeriod(new Date(now).getHours());
  const scene = period ? skyScene(period) : null;
  const colors = period ? skyColors(period) : null;
  const live = source === "live";
  const mascot = heroMascotState({
    source,
    approval: live ? sessions.filter((s) => s.status === "approval").length : 0,
    working: live ? sessions.filter((s) => s.status === "working").length : 0,
    fresh,
  });
  const stats = now === null ? null : homeStats(sessions, source, now);

  return (
    <section aria-label="Ringkasan" className="flex flex-col gap-2.5">
      {/* Pixel frame (2px border, stepped corners) instead of rounding; the
          sky gradient is the frame's fill. */}
      <div
        className={cn("pixel-frame overflow-hidden", desktop ? "h-64" : "h-40 [@media(max-height:700px)]:h-32")}
        style={period ? ({ "--pf-fill": SKY_BG[period] } as React.CSSProperties) : undefined}
      >
        {scene && colors && period && (
          <>
            {scene.stars && (
              <PixelSprite
                rows={STARS}
                colors={colors}
                size={desktop ? 120 : 80}
                className={cn("absolute top-2 left-[38%] opacity-70 motion-safe:animate-pulse", desktop && "top-4")}
              />
            )}
            {scene.cloud && (
              <PixelSprite
                rows={CLOUD}
                colors={colors}
                size={desktop ? 100 : 60}
                className="absolute top-1 left-[40%] opacity-35"
              />
            )}
            <PixelSprite
              rows={scene.body === "moon" ? MOON : SUN}
              colors={colors}
              size={desktop ? 100 : 60}
              className={cn("absolute", desktop ? "top-5 right-8" : SUN_POS[period])}
            />
          </>
        )}
        {/* Dithered horizon: a 2×2 checker one mascot-pixel per cell (6px at
            120px, 4px at 80px, 8px at 160px) fading the sky into the ground. */}
        <div
          aria-hidden
          className={cn(
            "pixel-dither absolute inset-x-0 [--pd-color:var(--hero-ground)]",
            desktop
              ? "bottom-4 h-4 [--pd-cell:8px]"
              : "bottom-3 h-3 [@media(max-height:700px)]:h-2 [@media(max-height:700px)]:[--pd-cell:4px]"
          )}
        />
        {/* Ground. Its height = the cat grid's 2 empty bottom rows at this
            scale, so the paws rest exactly on it. */}
        <div aria-hidden className={cn("absolute inset-x-0 bottom-0 bg-(--hero-ground)", desktop ? "h-4" : "h-3")} />
        <MascotCat
          state={mascot}
          size={desktop ? 160 : 120}
          className={cn(
            "absolute bottom-0",
            desktop ? "left-8" : "left-3 [@media(max-height:700px)]:!size-20"
          )}
        />
        <div
          className={cn(
            "absolute right-4 flex min-w-0 flex-col gap-0.5",
            desktop ? "bottom-10 left-[13.5rem]" : "bottom-6 left-[8.75rem] [@media(max-height:700px)]:left-[6.25rem]"
          )}
        >
          <p
            className={cn(
              // Hard 2px drop shadow (no blur): a retro accent that keeps the
              // existing font — no pixel-font asset.
              "truncate font-bold text-text-primary [text-shadow:2px_2px_0_var(--hero-greet-shadow)]",
              desktop ? "text-[30px] leading-9" : "text-[22px] leading-7"
            )}
          >
            {period ? greetingFor(period) : "Halo"}
          </p>
          <p className={cn("truncate text-text-secondary", desktop ? "text-[15px]" : "text-[13px]")}>
            {now === null ? " " : formatTanggal(now)}
          </p>
        </div>
      </div>

      {/* Mobile: label boleh wrap 2 baris (kartu ~87px inner di 390px tak muat
          "TERAKHIR AKTIF"). Tiap kartu = subgrid 3 baris (label/nilai/catatan)
          agar baris nilai sejajar antar kartu walau hanya satu label yang wrap;
          grid stretch menjaga tinggi kartu seragam. Desktop tetap satu baris. */}
      <dl className={cn("grid grid-cols-3", desktop ? "gap-3" : "gap-x-2")}>
        {(stats ?? PLACEHOLDER_STATS).map((stat) => (
          <div
            key={stat.label}
            className={cn(
              "pixel-frame min-w-0",
              desktop
                ? "flex flex-col gap-1 px-4 py-3"
                : "row-span-3 grid grid-cols-1 grid-rows-subgrid gap-y-0.5 px-3 py-2.5",
              stat.tone === "approval" && "[--pf-border:color-mix(in_srgb,var(--status-approval)_55%,transparent)]"
            )}
          >
            <dt
              className={cn(
                "text-[10px] font-semibold tracking-[0.08em] text-text-tertiary uppercase",
                desktop ? "truncate" : "line-clamp-2 leading-tight break-words"
              )}
            >
              {stat.label}
            </dt>
            <dd
              className={cn(
                "truncate font-semibold text-text-primary tabular-nums",
                desktop ? "text-[18px]" : "text-[15px]"
              )}
            >
              {stat.value}
            </dd>
            {stat.note && (
              <dd className={cn("truncate text-[11px]", STAT_TONE[stat.tone ?? "neutral"])}>{stat.note}</dd>
            )}
          </div>
        ))}
      </dl>
    </section>
  );
}

const PLACEHOLDER_STATS: HomeStat[] = [
  { label: "Hari ini", value: "—" },
  { label: "Berjalan", value: "—" },
  { label: "Terakhir aktif", value: "—" },
];
