"use client";

import { CircleHelp, MessageSquarePlus, Sparkles, Activity, X, type LucideIcon } from "lucide-react";

import { cn } from "cn";

/**
 * Slash command palette for the chat composer.
 *
 * Purely presentational + parsing helpers — state (highlight index, dismiss,
 * help card) lives in the Composer so its textarea keydown can drive the
 * palette without focus games. The menu is a plain anchored list (NOT a Radix
 * popover) so the textarea keeps focus while ArrowUp/Down/Enter navigate —
 * the Discord/Slack autocomplete pattern.
 *
 * Every surface here is NON-PERSISTENT: nothing is ever appended to the
 * gateway-backed transcript. Selecting a command clears the input, so a
 * desktop Enter can never send "/model" as a chat message.
 */

export type SlashCommandId = "help" | "model" | "new" | "status";

export interface SlashCommand {
  id: SlashCommandId;
  /** Typed form, e.g. "/model". */
  label: string;
  /** Indonesian description shown beside the label (and in the help card). */
  description: string;
  /** Argument hint after the command word, e.g. "[judul]". */
  argHint?: string;
  icon: LucideIcon;
}

export const SLASH_COMMANDS: SlashCommand[] = [
  {
    id: "help",
    label: "/help",
    description: "Daftar command & keterangannya",
    icon: CircleHelp,
  },
  {
    id: "model",
    label: "/model",
    description: "Ganti model — berlaku untuk sesi baru",
    icon: Sparkles,
  },
  {
    id: "new",
    label: "/new",
    description: "Sesi baru",
    argHint: "[judul]",
    icon: MessageSquarePlus,
  },
  {
    id: "status",
    label: "/status",
    description: "Model aktif, konteks & status gateway",
    icon: Activity,
  },
];

export interface ParsedSlashInput {
  /** True while the text begins with "/" (the palette's open condition). */
  active: boolean;
  /** Text after "/" up to the first space — the filter query. */
  query: string;
  /** Text after the first space (the /new title), null when none yet. */
  arg: string | null;
}

/** "/new halo dunia" → {active, query:"new", arg:"halo dunia"}; "halo /x" → inactive. */
export function parseSlashInput(value: string): ParsedSlashInput {
  if (!value.startsWith("/")) return { active: false, query: "", arg: null };
  const spaceIndex = value.indexOf(" ");
  if (spaceIndex === -1) return { active: true, query: value.slice(1), arg: null };
  return {
    active: true,
    query: value.slice(1, spaceIndex),
    arg: value.slice(spaceIndex + 1),
  };
}

/** Prefix filter (case-insensitive) on the command word. */
export function filterSlashCommands(query: string): SlashCommand[] {
  const q = query.trim().toLowerCase();
  if (!q) return SLASH_COMMANDS;
  return SLASH_COMMANDS.filter((command) => command.label.slice(1).toLowerCase().startsWith(q));
}

interface SlashPaletteProps {
  open: boolean;
  /** Filtered commands + the highlighted index (owned by the Composer). */
  items: SlashCommand[];
  activeIndex: number;
  /** The /help popover is open instead of the menu. */
  helpOpen: boolean;
  /** True when Arrows/Enter may drive the palette (known fine pointer). */
  keyboard: boolean;
  listId: string;
  onSelect: (command: SlashCommand) => void;
  onHelpClose: () => void;
}

/**
 * The anchored surface above the composer: the filtered command menu while
 * typing, or the /help card after picking /help. Both are dismissable and
 * leave no trace in the transcript.
 */
export function SlashPalette({
  open,
  items,
  activeIndex,
  helpOpen,
  keyboard,
  listId,
  onSelect,
  onHelpClose,
}: SlashPaletteProps) {
  if (!open && !helpOpen) return null;

  if (helpOpen) return <HelpCard onClose={onHelpClose} />;

  return (
    <div className="absolute inset-x-0 bottom-full z-30 mb-2">
      {/* pointerdown-prevented so tapping an item never steals focus from the
          textarea (focus loss would close the palette before the click). */}
      <div
        onPointerDown={(event) => event.preventDefault()}
        className="overflow-hidden rounded-[12px] border border-border-strong bg-surface-1 shadow-lg shadow-black/40"
      >
        {items.length === 0 ? (
          <p className="px-3 py-3 text-[13px] text-text-tertiary">
            Tidak ada command yang cocok — teks akan dikirim apa adanya.
          </p>
        ) : (
          <ul role="listbox" id={listId} aria-label="Command composer" className="max-h-[300px] overflow-y-auto py-1">
            {items.map((command, index) => {
              const Icon = command.icon;
              const active = index === activeIndex;
              return (
                <li key={command.id} role="option" id={`${listId}-${command.id}`} aria-selected={active}>
                  <button
                    type="button"
                    tabIndex={-1}
                    onClick={() => onSelect(command)}
                    className={cn(
                      "flex min-h-11 w-full items-center gap-3 px-3 text-left outline-none transition-colors",
                      active ? "bg-surface-3" : "hover:bg-surface-2",
                      // Keyboard nav owns the highlight; hover must not fight it.
                      keyboard && "[&:hover]:bg-transparent"
                    )}
                  >
                    <span
                      className={cn(
                        "flex size-7 shrink-0 items-center justify-center rounded-[8px] border",
                        active
                          ? "border-primary/40 bg-primary/15 text-accent-ink"
                          : "border-border bg-surface-2 text-text-secondary"
                      )}
                    >
                      <Icon className="size-3.5" aria-hidden />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-baseline gap-1.5">
                        <code className="text-[14px] font-medium text-text-primary">{command.label}</code>
                        {command.argHint && (
                          <span className="text-[12px] text-text-tertiary">{command.argHint}</span>
                        )}
                      </span>
                      <span className="block truncate text-[12px] text-text-tertiary">
                        {command.description}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}

/** The /help surface: every command + description, non-persistent. */
function HelpCard({ onClose }: { onClose: () => void }) {
  return (
    <>
      {/* Click-away catcher — the card closes without touching the transcript. */}
      <button
        type="button"
        tabIndex={-1}
        aria-label="Tutup bantuan"
        onClick={onClose}
        className="fixed inset-0 z-20 cursor-default"
      />
      <div
        onPointerDown={(event) => event.preventDefault()}
        className="absolute inset-x-0 bottom-full z-30 mb-2"
      >
        <div className="overflow-hidden rounded-[12px] border border-border-strong bg-surface-1 shadow-lg shadow-black/40">
          <div className="flex items-center justify-between gap-2 border-b border-border py-2 pr-1.5 pl-3">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-text-tertiary">
              Command composer
            </p>
            <button
              type="button"
              aria-label="Tutup bantuan"
              onClick={onClose}
              className="flex size-9 items-center justify-center rounded-[8px] text-text-secondary outline-none hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-ring/50"
            >
              <X className="size-4" aria-hidden />
            </button>
          </div>
          <ul className="py-1">
            {SLASH_COMMANDS.map((command) => {
              const Icon = command.icon;
              return (
                <li key={command.id} className="flex min-h-11 items-center gap-3 px-3 text-left">
                  <span className="flex size-7 shrink-0 items-center justify-center rounded-[8px] border border-border bg-surface-2 text-text-secondary">
                    <Icon className="size-3.5" aria-hidden />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-baseline gap-1.5">
                      <code className="text-[14px] font-medium text-text-primary">{command.label}</code>
                      {command.argHint && (
                        <span className="text-[12px] text-text-tertiary">{command.argHint}</span>
                      )}
                    </span>
                    <span className="block text-[12px] text-text-tertiary">{command.description}</span>
                  </span>
                </li>
              );
            })}
          </ul>
          <p className="border-t border-border px-3 py-2 text-[11px] text-text-tertiary">
            Hasil command hanya tampil sesaat — tidak pernah dikirim ke percakapan.
          </p>
        </div>
      </div>
    </>
  );
}
