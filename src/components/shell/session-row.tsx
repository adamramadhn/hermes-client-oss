"use client";

import Link from "next/link";
import { isSesiHabisReason, PESAN_SESI_HABIS } from "@/lib/auth/sesi-akses";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Ellipsis, Pencil, Pin, PinOff, Star, StarOff, Trash2 } from "lucide-react";

import { cn } from "cn";
import type { Session } from "@/lib/mock";
import {
  announceSessionsChanged,
  deleteProxySession,
  renameProxySession,
} from "@/lib/gateway/client";
import { StatusBadge } from "@/components/shell/status-badge";
import { setSessionMark, useSessionPrefs } from "@/hooks/use-session-prefs";
import { AppIcon } from "@/components/theme/app-icon";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

/** Row copy. `en` is the rail (unchanged); `id` is the homescreen. */
const COPY = {
  en: {
    busy: "Session is running. Try again when it's idle.",
    timeout: "Gateway timed out. Try again.",
    unreachable: "Gateway unreachable.",
    refused: (reason: string) => `Gateway refused: ${reason}`,
    titleLabel: "Session title",
    options: (title: string) => `Options for ${title}`,
    rename: "Rename",
    pin: "Pin",
    unpin: "Unpin",
    favorite: "Add to favorites",
    unfavorite: "Remove from favorites",
    pinnedMark: "Pinned",
    favoriteMark: "Favorite",
    del: "Delete",
    deleting: "Deleting…",
    cancel: "Cancel",
    confirmTitle: "Delete this session?",
    confirmBody: (title: string) => `“${title}” and its transcript will be removed from the gateway. This can’t be undone.`,
    status: undefined as Partial<Record<"working" | "approval" | "error", string>> | undefined,
  },
  id: {
    busy: "Sesi sedang berjalan. Coba lagi saat sudah diam.",
    timeout: "Gateway tidak menjawab. Coba lagi.",
    unreachable: "Gateway tak terjangkau.",
    refused: (reason: string) => `Gateway menolak: ${reason}`,
    titleLabel: "Judul sesi",
    options: (title: string) => `Opsi untuk ${title}`,
    rename: "Ubah nama",
    pin: "Sematkan",
    unpin: "Lepas sematan",
    favorite: "Favorit",
    unfavorite: "Hapus dari favorit",
    pinnedMark: "Disematkan",
    favoriteMark: "Favorit",
    del: "Hapus",
    deleting: "Menghapus…",
    cancel: "Batal",
    confirmTitle: "Hapus sesi ini?",
    confirmBody: (title: string) => `“${title}” beserta transkripnya akan dihapus dari gateway. Tindakan ini tidak bisa dibatalkan.`,
    status: { working: "Bekerja", approval: "Persetujuan", error: "Galat" } as Partial<
      Record<"working" | "approval" | "error", string>
    >,
  },
};
type RowCopy = (typeof COPY)["en"];

function friendlyReason(reason: string, t: RowCopy) {
  if (isSesiHabisReason(reason)) return PESAN_SESI_HABIS;
  if (/busy|running|idle|lease/i.test(reason)) return t.busy;
  if (reason === "timeout") return t.timeout;
  if (/disconnected|unconfigured|network/i.test(reason)) return t.unreachable;
  return t.refused(reason);
}

/**
 * THE one session-row component (rail + mobile root).
 * Plain rows; the selected row gets surface bg + a 2px accent left
 * indicator. Context bar only when >0%, always accent on the gray track.
 * `manageable` (live gateway rows only) adds the Pin / Favorit / Rename /
 * Delete menu. Pin + star marks (per-device, useSessionPrefs) show as small
 * icons after the title; `hidePinMark` drops the pin inside "Disematkan".
 * `data-pixel="card"` is an inert hook: only the pixel theme turns the row
 * into a framed card (globals.css); theme OFF keeps the plain row.
 */
export function SessionRow({
  session,
  active = false,
  size = "mobile",
  manageable = false,
  lang = "en",
  hidePinMark = false,
}: {
  session: Session;
  active?: boolean;
  size?: "mobile" | "rail";
  manageable?: boolean;
  /** UI copy language; default keeps the rail's English. */
  lang?: "en" | "id";
  /** Inside the "Disematkan" section the pin mark is redundant. */
  hidePinMark?: boolean;
}) {
  const t: RowCopy = COPY[lang];
  const { isPinned, isFavorite } = useSessionPrefs();
  const pinned = isPinned(session.id);
  const favorite = isFavorite(session.id);
  const router = useRouter();
  const [title, setTitle] = useState(session.title);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(session.title);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Follow list refreshes unless an edit is in flight.
  useEffect(() => {
    if (!editing && !saving) setTitle(session.title);
  }, [session.title, editing, saving]);

  useEffect(() => {
    if (editing) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [editing]);

  const commitRename = async () => {
    const next = draft.trim();
    setEditing(false);
    if (!next || next === title) return;
    const previous = title;
    setTitle(next);
    setSaving(true);
    setError(null);
    const result = await renameProxySession(session.id, next);
    setSaving(false);
    if (!result.ok) {
      setTitle(previous);
      setError(friendlyReason(result.reason, t));
      return;
    }
    announceSessionsChanged();
  };

  const confirmDelete = async () => {
    setDeleting(true);
    setDeleteError(null);
    const result = await deleteProxySession(session.id);
    setDeleting(false);
    if (!result.ok) {
      setDeleteError(friendlyReason(result.reason, t));
      return;
    }
    setConfirmOpen(false);
    announceSessionsChanged();
    if (active) router.push("/");
  };

  const rowClass = cn(
    "group/row relative flex w-full flex-col gap-1 rounded-[10px] py-2.5 pr-2.5 pl-3 transition-colors",
    "hover:bg-surface-2/70 focus-visible:bg-surface-2/70",
    active && "bg-surface-2"
  );

  const titleClass = cn(
    "min-w-0 flex-1 truncate font-semibold text-text-primary",
    size === "mobile" ? "text-[15px]" : "text-sm"
  );

  // Inert theme hooks (pixel theme only — see globals.css "Session cards").
  const rowHooks = {
    "data-pixel": "card",
    "data-active": active ? "" : undefined,
    "data-status": session.status,
  } as const;

  const body = (
    <>
      {/* 2px accent indicator on the selected row (desktop-style). */}
      <span
        aria-hidden
        data-row-indicator
        className={cn(
          "absolute inset-y-1 left-0 w-0.5 rounded-full bg-primary transition-opacity",
          active ? "opacity-100" : "opacity-0"
        )}
      />
      {/* Touch: the ⋯ trigger is always visible, so its column is reserved.
          Pointer: it only appears on hover/focus and covers the timestamp. */}
      <div className={cn("flex w-full items-center gap-2", manageable && "pointer-coarse:pr-9")}>
        {editing ? (
          <input
            ref={inputRef}
            value={draft}
            maxLength={200}
            aria-label={t.titleLabel}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={() => void commitRename()}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                event.preventDefault();
                void commitRename();
              } else if (event.key === "Escape") {
                event.preventDefault();
                setEditing(false);
              }
            }}
            className={cn(
              titleClass,
              "h-6 rounded-md border border-border-strong bg-canvas px-1.5 outline-none focus:border-text-tertiary"
            )}
          />
        ) : (
          <span className={titleClass}>{title}</span>
        )}
        {(favorite || (pinned && !hidePinMark)) && (
          <span className="flex shrink-0 items-center gap-1 text-text-tertiary">
            {pinned && !hidePinMark && (
              <>
                <AppIcon icon={Pin} pixel="pin" className="size-3.5" />
                <span className="sr-only">{t.pinnedMark}</span>
              </>
            )}
            {favorite && (
              <>
                <AppIcon icon={Star} pixel="star" className="size-3.5 fill-current" />
                <span className="sr-only">{t.favoriteMark}</span>
              </>
            )}
          </span>
        )}
        <StatusBadge
          status={session.status}
          label={session.status === "idle" ? undefined : t.status?.[session.status]}
        />
        <span className="shrink-0 text-right text-xs whitespace-nowrap text-text-tertiary tabular-nums">
          {session.time}
        </span>
      </div>
      <p className="w-full truncate text-[13px] leading-4 text-text-secondary">
        {session.preview}
      </p>
      {error && (
        <p role="alert" className="text-xs text-status-error">
          {error}
        </p>
      )}
    </>
  );

  if (!manageable) {
    return (
      <Link href={`/s/${session.id}`} aria-current={active ? "page" : undefined} className={rowClass} {...rowHooks}>
        {body}
      </Link>
    );
  }

  return (
    <div className="group/manage relative">
      {editing ? (
        <div className={rowClass} {...rowHooks}>{body}</div>
      ) : (
        <Link href={`/s/${session.id}`} aria-current={active ? "page" : undefined} className={rowClass} {...rowHooks}>
          {body}
        </Link>
      )}

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={t.options(title)}
            className={cn(
              "touch-hit absolute top-1.5 right-1.5 flex size-8 items-center justify-center rounded-md bg-surface-2 text-text-tertiary transition-opacity pointer-coarse:bg-transparent",
              "hover:bg-surface-3 hover:text-text-primary focus-visible:bg-surface-3 data-[state=open]:bg-surface-3 data-[state=open]:text-text-primary",
              // Touch: always visible. Pointer: reveal on row hover/focus.
              "pointer-fine:opacity-0 pointer-fine:group-hover/manage:opacity-100 pointer-fine:group-focus-within/manage:opacity-100 pointer-fine:data-[state=open]:opacity-100",
              editing && "hidden"
            )}
          >
            <AppIcon icon={Ellipsis} pixel="more" className="size-4" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-48">
          <DropdownMenuItem onSelect={() => setSessionMark("pinned", session.id, !pinned)}>
            {pinned ? <AppIcon icon={PinOff} pixel="pin" /> : <AppIcon icon={Pin} pixel="pin" />}
            {pinned ? t.unpin : t.pin}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setSessionMark("favorite", session.id, !favorite)}>
            {favorite ? <AppIcon icon={StarOff} pixel="star" /> : <AppIcon icon={Star} pixel="star" />}
            {favorite ? t.unfavorite : t.favorite}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            onSelect={() => {
              setDraft(title);
              setError(null);
              setEditing(true);
            }}
          >
            <AppIcon icon={Pencil} pixel="pencil" />
            {t.rename}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            variant="destructive"
            onSelect={() => {
              setDeleteError(null);
              setConfirmOpen(true);
            }}
          >
            <AppIcon icon={Trash2} pixel="trash" />
            {t.del}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <AlertDialog open={confirmOpen} onOpenChange={(open) => !deleting && setConfirmOpen(open)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="text-balance">{t.confirmTitle}</AlertDialogTitle>
            <AlertDialogDescription className="text-pretty">
              {t.confirmBody(title)}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {deleteError && (
            <p role="alert" className="text-sm text-status-error">
              {deleteError}
            </p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>{t.cancel}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={deleting}
              onClick={(event) => {
                event.preventDefault();
                void confirmDelete();
              }}
            >
              {deleting ? t.deleting : t.del}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
