"use client";

import { useId, useState } from "react";
import { Check, ChevronDown, MessageCircleQuestion, Send, SkipForward } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { ClarifyQuestion } from "@/lib/turn-activity/model";
import { encodeClarifyAnswer, splitRecommended } from "@/lib/clarify/answer";
import { cn } from "cn";

export interface ClarifyCardProps {
  question: string;
  choices?: string[];
  multiSelect?: boolean;
  busy?: boolean;
  error?: string | null;
  onAnswer: (answer: string) => void;
  className?: string;
}

/** Choice label + "Disarankan" tag (the "(Recommended)" suffix is display-only). */
function ChoiceLabel({ choice }: { choice: string }) {
  const { label, recommended } = splitRecommended(choice);
  return (
    <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5">
      <span className="min-w-0 break-words">{label}</span>
      {recommended && (
        <span
          data-pixel="square"
          className="shrink-0 rounded-full bg-status-working/15 px-1.5 py-px text-[11px] font-medium text-status-working"
        >
          Disarankan
        </span>
      )}
    </span>
  );
}

/**
 * Clarify prompt card (from the real `clarify.request` event). The CHOICES
 * are the primary answer path:
 *  - single select → full-width option buttons, one tap answers;
 *  - multi select → square toggle rows + "Kirim jawaban" (enabled at ≥1
 *    pick), sent as a JSON array string (see lib/clarify/answer.ts).
 * One compact free-text path ("Jawaban lain…", collapsed until opened) plus
 * skip. Open-ended questions (no choices) show the text field directly.
 * → `clarify.respond` {session_id, execution_generation, prompt_id, answer}.
 * Parent unmounts it once answered; the recap lives in the turn activity block.
 */
export function ClarifyCard({
  question,
  choices = [],
  multiSelect = false,
  busy = false,
  error = null,
  onAnswer,
  className,
}: ClarifyCardProps) {
  const [draft, setDraft] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [otherOpen, setOtherOpen] = useState(false);
  const otherId = useId();
  const hasChoices = choices.length > 0;
  const multi = multiSelect && hasChoices;

  const send = (answer: string) => {
    if (busy) return;
    onAnswer(answer);
    setDraft("");
  };
  const toggle = (choice: string) =>
    setPicked((list) => (list.includes(choice) ? list.filter((c) => c !== choice) : [...list, choice]));
  // Free text field: always visible for open-ended questions, else on demand.
  const showText = !hasChoices || otherOpen;

  return (
    <div
      data-pixel="frame"
      className={cn(
        "flex w-full flex-col gap-3 rounded-[12px] border border-status-working/35 bg-status-working/5 p-4",
        className
      )}
    >
      <div className="flex items-start gap-2.5">
        <span
          data-pixel="square"
          className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-status-working/10 text-status-working"
        >
          <MessageCircleQuestion className="size-[15px]" aria-hidden />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5 pt-0.5">
          <p className="text-[15px] leading-5 font-semibold text-pretty text-text-primary">{question}</p>
          {multi && <p className="text-[12px] text-text-secondary">Boleh pilih lebih dari satu.</p>}
        </div>
      </div>

      {hasChoices && !multi && (
        <div role="group" aria-label="Pilihan jawaban" className="flex w-full flex-col gap-2">
          {choices.map((choice) => (
            <button
              key={choice}
              type="button"
              disabled={busy}
              onClick={() => send(encodeClarifyAnswer([choice], false))}
              data-pixel="button"
              className="flex min-h-11 w-full items-center gap-2 rounded-[10px] border border-border-strong bg-surface-1 px-3.5 py-2.5 text-left text-[15px] leading-5 font-medium text-text-primary transition-colors hover:bg-surface-2 disabled:opacity-50 in-data-[theme=pixel]:border-0 in-data-[theme=pixel]:bg-surface-2 in-data-[theme=pixel]:hover:bg-surface-3"
            >
              <ChoiceLabel choice={choice} />
            </button>
          ))}
        </div>
      )}

      {multi && (
        <>
          <div role="group" aria-label="Pilihan jawaban" className="flex w-full flex-col gap-1.5">
            {choices.map((choice) => {
              const on = picked.includes(choice);
              return (
                <button
                  key={choice}
                  type="button"
                  role="checkbox"
                  aria-checked={on}
                  disabled={busy}
                  onClick={() => toggle(choice)}
                  data-pixel="square"
                  className={cn(
                    "flex min-h-11 w-full items-center gap-3 rounded-[10px] border px-3.5 py-2.5 text-left text-[15px] leading-5 transition-colors disabled:opacity-50",
                    on
                      ? "border-status-working/60 bg-status-working/10 font-medium text-text-primary"
                      : "border-border bg-surface-1 text-text-primary hover:bg-surface-2"
                  )}
                >
                  <span
                    aria-hidden
                    data-pixel="check"
                    className={cn(
                      "flex size-5 shrink-0 items-center justify-center rounded-[5px] border-[1.5px]",
                      on ? "border-status-working bg-status-working text-canvas" : "border-text-tertiary bg-transparent"
                    )}
                  >
                    {on && <Check className="size-3.5" strokeWidth={3} />}
                  </span>
                  <ChoiceLabel choice={choice} />
                </button>
              );
            })}
          </div>
          <Button
            type="button"
            disabled={busy || picked.length === 0}
            onClick={() =>
              // Keep the offered order, not the tap order.
              send(encodeClarifyAnswer(choices.filter((c) => picked.includes(c)), true))
            }
            data-pixel="button"
            className="h-11 w-full gap-2 rounded-[10px] bg-primary text-[15px] font-semibold text-on-accent hover:bg-accent-hover disabled:bg-surface-3 disabled:text-text-tertiary disabled:opacity-100"
          >
            <Send className="size-4" aria-hidden />
            {busy ? "Mengirim…" : picked.length > 0 ? `Kirim jawaban (${picked.length})` : "Kirim jawaban"}
          </Button>
        </>
      )}

      <div className="flex w-full flex-col gap-2">
        {hasChoices && (
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              aria-expanded={otherOpen}
              aria-controls={otherId}
              onClick={() => setOtherOpen((v) => !v)}
              className="-ml-1 flex min-h-11 items-center gap-1.5 rounded-md px-1 text-[13px] font-medium text-text-secondary hover:text-text-primary"
            >
              Jawaban lain…
              <ChevronDown
                aria-hidden
                className={cn("size-4 transition-transform motion-reduce:transition-none", otherOpen && "rotate-180")}
              />
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => send("")}
              className="-mr-1 flex min-h-11 items-center gap-1.5 rounded-md px-1 text-[13px] text-text-tertiary hover:text-text-secondary disabled:opacity-50"
            >
              <SkipForward className="size-3.5" aria-hidden />
              Lewati
            </button>
          </div>
        )}

        {showText && (
          <form
            id={otherId}
            onSubmit={(event) => {
              event.preventDefault();
              if (draft.trim()) send(draft.trim());
            }}
            data-pixel="square"
            className="flex w-full items-center gap-1.5 rounded-full border border-border-strong bg-code-bg py-1 pr-1 pl-3.5 focus-within:border-text-tertiary"
          >
            <Input
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              placeholder="Ketik jawabanmu…"
              aria-label="Jawaban bebas"
              autoFocus={hasChoices}
              className="h-9 min-w-0 flex-1 rounded-none border-0 bg-transparent px-0 text-[15px] shadow-none focus-visible:border-0 focus-visible:ring-0 dark:bg-transparent"
            />
            {!hasChoices && (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label="Lewati pertanyaan"
                disabled={busy}
                onClick={() => send("")}
                className="shrink-0 rounded-full"
              >
                <SkipForward className="text-text-tertiary" />
              </Button>
            )}
            <Button
              type="submit"
              size="icon"
              disabled={busy || !draft.trim()}
              aria-label="Kirim jawaban"
              data-pixel="button"
              className="shrink-0 rounded-full bg-primary text-on-accent hover:bg-accent-hover"
            >
              <Send />
            </Button>
          </form>
        )}
      </div>

      {error && (
        <p role="alert" className="text-[12px] text-status-error">
          {error}
        </p>
      )}
    </div>
  );
}

/**
 * Read-only "pertanyaan + pilihan" block for a clarify tool call in the
 * transcript (history/live timeline) — same visual language as the card,
 * never a JSON blob. The picked choice(s) are marked once the result lands.
 * It cannot answer: a parked prompt needs the live event's prompt_id.
 */
export function ClarifyRecap({
  items,
  pending = false,
  className,
}: {
  items: readonly ClarifyQuestion[];
  /** Tool still running (waiting for the user). */
  pending?: boolean;
  className?: string;
}) {
  return (
    <div
      data-pixel="frame"
      className={cn(
        "flex w-full min-w-0 flex-col gap-3 rounded-[10px] border border-border bg-surface-1 px-3 py-2.5",
        className
      )}
    >
      {items.map((item, index) => {
        const picks = new Set((item.answer ?? []).map((a) => splitRecommended(a).label));
        const typed = (item.answer ?? []).filter(
          (a) => !item.choices.some((c) => splitRecommended(c).label === splitRecommended(a).label)
        );
        const status =
          item.status === "answered" && item.answer?.length ? (
            typed.length > 0 || item.choices.length === 0 ? (
              <>
                Jawaban: <span className="text-text-primary">{(typed.length > 0 ? typed : item.answer).join(", ")}</span>
              </>
            ) : (
              "Dijawab."
            )
          ) : item.status === "skipped" ? (
            "Dilewati."
          ) : item.status === "unanswered" ? (
            "Tidak dijawab."
          ) : pending ? (
            "Menunggu jawaban…"
          ) : null;
        return (
          <div key={index} className="flex min-w-0 flex-col gap-1.5">
            <div className="flex items-start gap-2">
              <MessageCircleQuestion aria-hidden className="mt-0.5 size-4 shrink-0 text-status-working" />
              <p className="min-w-0 flex-1 text-[14px] leading-5 font-medium text-pretty text-text-primary">
                {items.length > 1 && <span className="text-text-tertiary">{index + 1}. </span>}
                {item.question}
              </p>
            </div>
            {item.choices.length > 0 && (
              <ul
                aria-label={item.multi ? "Pilihan (boleh lebih dari satu)" : "Pilihan"}
                className="flex flex-col gap-1 pl-6"
              >
                {item.choices.map((choice) => {
                  const on = picks.has(splitRecommended(choice).label);
                  return (
                    <li
                      key={choice}
                      data-pixel="square"
                      className={cn(
                        "flex items-center gap-2 rounded-md border px-2.5 py-1.5 text-[13px] leading-5",
                        on
                          ? "border-status-working/50 bg-status-working/10 text-text-primary"
                          : "border-border text-text-secondary"
                      )}
                    >
                      {on ? (
                        <Check aria-label="dipilih" className="size-3.5 shrink-0 text-status-working" />
                      ) : (
                        <span aria-hidden className="size-3.5 shrink-0" />
                      )}
                      <ChoiceLabel choice={choice} />
                    </li>
                  );
                })}
              </ul>
            )}
            {status && <p className="pl-6 text-[13px] leading-5 text-text-secondary">{status}</p>}
          </div>
        );
      })}
    </div>
  );
}
