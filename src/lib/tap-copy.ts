"use client";

import type { ReactNode } from "react";

/**
 * Tap-to-copy helper: clipboard + feedback global ("Tersalin" toast +
 * haptic `navigator.vibrate(10)`). Toast state hidup di module store kecil
 * sehingga MarkdownMessage (satu sumber render live + persisted + mock)
 * bisa memasang host-nya sendiri tanpa props plumbing.
 */

const COPY_TOAST_EVENT = "hermes:copy-toast";
const COPY_TOAST_MS = 1600;

export type CopyToastListener = () => void;

let toastMessage: string | null = null;
let clearTimer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<CopyToastListener>();

export function subscribeCopyToast(listener: CopyToastListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Snapshot untuk useSyncExternalStore. */
export function getCopyToastMessage(): string | null {
  return toastMessage;
}

function emit(): void {
  for (const listener of listeners) listener();
}

/** Feedback copy: toast "Tersalin" + haptic (Android; no-op di iOS/desktop). */
export function notifyCopied(message = "Tersalin"): void {
  toastMessage = message;
  emit();
  if (clearTimer !== null) clearTimeout(clearTimer);
  clearTimer = setTimeout(() => {
    toastMessage = null;
    clearTimer = null;
    emit();
  }, COPY_TOAST_MS);
  if (typeof navigator !== "undefined") navigator.vibrate?.(10);
}

/** Copy plain text + feedback. Returns false bila clipboard tak tersedia. */
export async function copyPlain(text: string): Promise<boolean> {
  try {
    const clipboard = typeof navigator !== "undefined" ? navigator.clipboard : undefined;
    if (!clipboard?.writeText) return false;
    await clipboard.writeText(text);
  } catch {
    return false;
  }
  notifyCopied();
  return true;
}

/**
 * Tap-to-copy tidak boleh menyalin ketika klik mengenai elemen interaktif
 * (link harus tetap navigasi, chip/kartu secret punya alur sendiri) atau
 * saat user sedang menyeleksi teks (long-press = seleksi native).
 */
export function tapCopyBlocked(target: EventTarget | null): boolean {
  const el = target instanceof Element ? target : null;
  if (el?.closest("a, button, [data-no-tap-copy]")) return true;
  if (typeof window !== "undefined") {
    const selection = window.getSelection();
    if (selection && selection.toString().length > 0) return true;
  }
  return false;
}

/* ------------------------------------------------------------------ */
/* Plain-text helpers                                                  */
/* ------------------------------------------------------------------ */

/** Flatten ReactNode (hasil render react-markdown) menjadi teks polos. */
export function nodeToPlainText(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(nodeToPlainText).join("");
  if (typeof node === "object" && "props" in node) {
    const props = (node as { props?: { children?: ReactNode } }).props;
    return nodeToPlainText(props?.children);
  }
  return "";
}

/** Rapikan teks item/cell untuk clipboard: baris jadi spasi, spasi ganda 1. */
export function cleanCopyText(text: string): string {
  return text
    .replace(/[ \t]*\n[ \t]*/g, " ")
    .replace(/ {2,}/g, " ")
    .trim();
}

export { COPY_TOAST_EVENT };
