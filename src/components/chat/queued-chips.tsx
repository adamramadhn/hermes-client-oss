"use client";

import { useState } from "react";
import { Check, Clock3, Pencil, Send, WifiOff, X } from "lucide-react";

import type { QueuedMessage } from "@/lib/mock";
import { Button } from "@/components/ui/button";

type QueueVariant = "gateway" | "offline";

const VARIANT_COPY: Record<QueueVariant, { icon: typeof Clock3; label: string; hint: string }> = {
  gateway: { icon: Clock3, label: "Antrian", hint: "terkirim setelah giliran selesai" },
  offline: { icon: WifiOff, label: "Antrian offline", hint: "terkirim otomatis saat tersambung" },
};

/**
 * Pending messages rendered as ONE dashed "Antrian" group with compact rows —
 * deliberately unlike a user bubble (no surface-2 block), so nobody mistakes
 * a queued item for a message already in the chat.
 */
export function QueuedChips({
  items,
  onEdit,
  onRemove,
  onSendNow,
  variant = "gateway",
}: {
  items: QueuedMessage[];
  onEdit: (id: string, text: string) => void;
  onRemove: (id: string) => void;
  onSendNow: (id: string) => void;
  variant?: QueueVariant;
}) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");

  if (items.length === 0) return null;

  const copy = VARIANT_COPY[variant];
  const HeaderIcon = copy.icon;

  const beginEdit = (item: QueuedMessage) => {
    setEditingId(item.id);
    setDraft(item.text);
  };

  const commitEdit = () => {
    if (!editingId) return;
    const text = draft.trim();
    if (text) onEdit(editingId, text);
    setEditingId(null);
    setDraft("");
  };

  return (
    <section
      data-pixel="square"
      className="w-full rounded-lg border border-dashed border-border-strong bg-transparent px-2 pt-1.5 pb-0.5"
      aria-label={`${copy.label} (${items.length})`}
    >
      <header className="flex min-w-0 items-center gap-1.5 px-1 pb-1 text-xs text-text-tertiary">
        <HeaderIcon className="size-3.5 shrink-0" aria-hidden />
        <span className="shrink-0 font-medium">
          {copy.label} ({items.length})
        </span>
        <span aria-hidden className="shrink-0">
          ·
        </span>
        <span className="min-w-0 truncate">{copy.hint}</span>
      </header>

      <ul className="flex flex-col divide-y divide-border/50">
        {items.map((item) => {
          const editing = editingId === item.id;
          return (
            <li key={item.id} className="flex min-h-10 w-full items-center gap-0.5 py-0.5 pl-1">
              {editing ? (
                <input
                  autoFocus
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      commitEdit();
                    }
                    if (event.key === "Escape") {
                      setEditingId(null);
                      setDraft("");
                    }
                  }}
                  onBlur={commitEdit}
                  aria-label="Edit queued message"
                  className="min-w-0 flex-1 rounded-md bg-surface-1 px-2 py-1.5 text-[13px] text-text-primary outline-none focus-visible:ring-1 focus-visible:ring-border-strong"
                />
              ) : (
                <span className="line-clamp-2 min-w-0 flex-1 px-0.5 text-[13px] leading-snug break-words text-text-secondary">
                  {item.text}
                </span>
              )}

              {editing ? (
                <Button
                  type="button"
                  variant="ghost"
                  aria-label="Save edit"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={commitEdit}
                  className="size-10 shrink-0 rounded-md"
                >
                  <Check className="size-4 text-status-connected" aria-hidden />
                </Button>
              ) : (
                <>
                  <Button
                    type="button"
                    variant="ghost"
                    aria-label="Edit queued message"
                    onClick={() => beginEdit(item)}
                    className="size-10 shrink-0 rounded-md text-text-tertiary hover:text-text-primary"
                  >
                    <Pencil className="size-4" aria-hidden />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    aria-label="Remove queued message"
                    onClick={() => onRemove(item.id)}
                    className="size-10 shrink-0 rounded-md text-text-tertiary hover:text-status-error"
                  >
                    <X className="size-4" aria-hidden />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    aria-label={`Send now: ${item.text}`}
                    title="Kirim sekarang"
                    onClick={() => onSendNow(item.id)}
                    className="size-10 shrink-0 rounded-md text-accent-link hover:bg-accent-muted"
                  >
                    <Send className="size-4" aria-hidden />
                  </Button>
                </>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
