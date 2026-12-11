"use client";

import { useEffect, useRef } from "react";
import { Dialog as DialogPrimitive } from "radix-ui";
import { ChevronLeft, ChevronRight, X } from "lucide-react";

import { cn } from "cn";

export interface LightboxImage {
  src: string;
  name?: string;
}

/**
 * Full-screen in-app image viewer — attachments open HERE instead of a new
 * browser tab (an installed PWA would leave the app and may hit the CF Access
 * login again). Radix Dialog supplies the portal, focus trap, Escape, body
 * scroll-lock and inert background; on top: tap outside the image closes,
 * the Android/browser back gesture closes (one history entry while open),
 * prev/next across one strip. Pinch-zoom is left to the browser (the stage
 * scrolls when the image is zoomed past the viewport).
 *
 * `index` null = closed.
 */
export function ImageLightbox({
  images,
  index,
  onIndexChange,
}: {
  images: readonly LightboxImage[];
  index: number | null;
  onIndexChange: (index: number | null) => void;
}) {
  const open = index !== null && index >= 0 && index < images.length;
  const current = open ? images[index] : null;
  const many = images.length > 1;
  useBackToClose(open, () => onIndexChange(null));

  const go = (delta: number) => {
    if (!open || !many) return;
    onIndexChange((index + delta + images.length) % images.length);
  };

  return (
    <DialogPrimitive.Root open={open} onOpenChange={(next) => !next && onIndexChange(null)}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/90 data-open:animate-in data-open:fade-in-0 motion-reduce:animate-none" />
        <DialogPrimitive.Content
          aria-modal="true"
          aria-describedby={undefined}
          onKeyDown={(event) => {
            if (event.key === "ArrowLeft") go(-1);
            else if (event.key === "ArrowRight") go(1);
          }}
          className="fixed inset-0 z-50 flex flex-col pt-safe pb-safe text-white outline-none"
        >
          <DialogPrimitive.Title className="sr-only">
            {current?.name ? `Lampiran: ${current.name}` : "Lampiran gambar"}
          </DialogPrimitive.Title>

          <div className="flex h-14 shrink-0 items-center gap-2 pr-2 pl-4">
            <p className="min-w-0 flex-1 truncate text-[14px] text-white/85">
              {current?.name ?? ""}
              {many && open && (
                <span className="ml-2 text-white/60 tabular-nums">
                  {index + 1}/{images.length}
                </span>
              )}
            </p>
            <DialogPrimitive.Close
              aria-label="Tutup"
              className="flex size-11 shrink-0 items-center justify-center rounded-full bg-white/10 text-white hover:bg-white/20 focus-visible:outline-2 focus-visible:outline-white"
            >
              <X className="size-5" aria-hidden />
            </DialogPrimitive.Close>
          </div>

          {/* Stage: a tap on the dark area (not the image) closes. */}
          <div
            className="relative flex min-h-0 flex-1 items-center justify-center overflow-auto overscroll-contain px-2 pb-2"
            onClick={(event) => {
              if (event.target === event.currentTarget) onIndexChange(null);
            }}
          >
            {current && (
              // eslint-disable-next-line @next/next/no-img-element -- object URL / proxied media
              <img
                key={current.src}
                src={current.src}
                alt={current.name ?? "Lampiran gambar"}
                draggable={false}
                className="max-h-full max-w-full object-contain select-none"
              />
            )}
            {many && (
              <>
                <NavButton side="left" label="Gambar sebelumnya" onClick={() => go(-1)} />
                <NavButton side="right" label="Gambar berikutnya" onClick={() => go(1)} />
              </>
            )}
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

function NavButton({ side, label, onClick }: { side: "left" | "right"; label: string; onClick: () => void }) {
  const Icon = side === "left" ? ChevronLeft : ChevronRight;
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      className={cn(
        "absolute top-1/2 flex size-11 -translate-y-1/2 items-center justify-center rounded-full bg-black/50 text-white hover:bg-black/70 focus-visible:outline-2 focus-visible:outline-white",
        side === "left" ? "left-2" : "right-2"
      )}
    >
      <Icon className="size-6" aria-hidden />
    </button>
  );
}

const MARK = "__hermesLightbox";

/**
 * While open, one extra history entry exists so the hardware/gesture back
 * closes the viewer instead of leaving the chat. Closing any other way pops
 * that entry again. The Next router's own state is spread into the entry, so
 * its popstate handling sees the same tree (no navigation).
 */
function useBackToClose(open: boolean, close: () => void) {
  const closeRef = useRef(close);
  useEffect(() => {
    closeRef.current = close;
  });

  useEffect(() => {
    if (!open || typeof window === "undefined") return;
    const prior = (window.history.state ?? {}) as Record<string, unknown>;
    window.history.pushState({ ...prior, [MARK]: true }, "");
    let poppedByBack = false;
    const onPop = () => {
      poppedByBack = true;
      closeRef.current();
    };
    window.addEventListener("popstate", onPop);
    return () => {
      window.removeEventListener("popstate", onPop);
      const state = window.history.state as Record<string, unknown> | null;
      if (!poppedByBack && state?.[MARK]) window.history.back();
    };
  }, [open]);
}
