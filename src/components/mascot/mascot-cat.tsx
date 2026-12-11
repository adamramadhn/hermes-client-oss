"use client";

import { useEffect, useRef } from "react";

import type { MascotVariant } from "@/lib/mascot/data";
import {
  POSE_FOR_STATE,
  STATE_FPS,
  frameFor,
  letterMap,
  type Grid,
  type MascotState,
} from "@/lib/mascot/engine";
import { useMascotPalettes } from "@/components/mascot/use-mascot-palettes";
import { cn } from "cn";

/** One shared 20×20 offscreen buffer (demo: OFF/octx), created on first draw. */
let offscreen: { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null = null;
function getOffscreen() {
  if (offscreen) return offscreen;
  const canvas = document.createElement("canvas");
  canvas.width = 20;
  canvas.height = 20;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  offscreen = { canvas, ctx };
  return offscreen;
}

/** Demo drawGrid: paint letters into the offscreen buffer, then blit unsmoothed. */
function drawGrid(target: HTMLCanvasElement, g: Grid, lmap: Record<string, string>) {
  const off = getOffscreen();
  const ctx = target.getContext("2d");
  if (!off || !ctx) return;
  off.ctx.clearRect(0, 0, 20, 20);
  for (let y = 0; y < 20; y++)
    for (let x = 0; x < 20; x++) {
      const c = g[y][x];
      if (c === ".") continue;
      off.ctx.fillStyle = lmap[c] || "#f00";
      off.ctx.fillRect(x, y, 1, 1);
    }
  ctx.imageSmoothingEnabled = false;
  ctx.clearRect(0, 0, 20, 20);
  ctx.drawImage(off.canvas, 0, 0);
}

/**
 * Pixel-cat mascot rendered from code (no image assets). The canvas stays at
 * 20×20 device pixels and is scaled by CSS with `image-rendering: pixelated`.
 * Decorative: aria-hidden. Honors prefers-reduced-motion (frozen on frame 0).
 */
export function MascotCat({
  state,
  size = 28,
  variant = "tabi",
  className,
}: {
  state: MascotState;
  /** CSS pixels (square). */
  size?: number;
  variant?: MascotVariant;
  className?: string;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const palettes = useMascotPalettes();
  const lmapRef = useRef<Record<string, string>>(letterMap(palettes[variant]));
  const stateRef = useRef({ state, t0: 0 });

  useEffect(() => {
    lmapRef.current = letterMap(palettes[variant]);
  }, [palettes, variant]);

  // A state change restarts its animation clock (demo: inst.t0 = now).
  useEffect(() => {
    stateRef.current = { state, t0: performance.now() };
  }, [state]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    let reduced = media.matches;
    let raf = 0;
    let lastKey = "";
    // Liveness instrumentation (demo __t/__tickErr): a throw inside the rAF
    // callback must never kill the loop, so every frame is guarded.
    let frames = 0;
    let errors = 0;

    const tick = (now: number) => {
      try {
        frames++;
        const { state: current, t0 } = stateRef.current;
        const pose = POSE_FOR_STATE[current];
        const f = reduced ? 0 : Math.max(0, Math.floor(((now - (t0 || now)) / 1000) * STATE_FPS[pose]));
        // Redraw only when the frame, pose or palette actually changes.
        const key = `${pose}:${f}:${lmapRef.current.B}${lmapRef.current.K}${lmapRef.current.W}${lmapRef.current.E}${lmapRef.current.D}${lmapRef.current.P}${lmapRef.current.N}`;
        if (key !== lastKey) {
          drawGrid(canvas, frameFor(pose, f), lmapRef.current);
          lastKey = key;
        }
      } catch {
        errors++;
      }
      canvas.dataset.frames = String(frames);
      if (errors) canvas.dataset.errors = String(errors);
      raf = requestAnimationFrame(tick);
    };

    const onMotion = () => {
      reduced = media.matches;
      lastKey = "";
    };
    media.addEventListener("change", onMotion);
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      media.removeEventListener("change", onMotion);
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      width={20}
      height={20}
      aria-hidden="true"
      data-mascot-state={state}
      className={cn("shrink-0 [image-rendering:pixelated]", className)}
      style={{ width: size, height: size }}
    />
  );
}
