"use client";

import { ExternalLink } from "lucide-react";

import { cn } from "cn";
import { EmptyNote, InlineError, LedgerSection, Pill, ROW_CLASS, type Tone } from "@/components/ledger/ledger-bits";
import { paragrafAman, teksAman } from "@/lib/ledger/escape";
import type { CairnQueueItem, CairnTask, Section, StatusQueue } from "@/lib/ledger/types";
import { QUEUE_STATUS_LABEL, queueRows, type ChainLink } from "@/lib/ledger/view";

const QUEUE_TONE: Record<StatusQueue, Tone> = {
  waiting: "neutral",
  ready: "ok",
  ci: "info",
  merged: "ok",
  halted: "danger",
};

function linkTone(status: ChainLink["status"]): string {
  if (status === "merged") return "text-status-connected";
  if (status === "halted" || status === "blocked") return "text-status-error";
  if (status === "ci") return "text-status-working";
  return "text-text-secondary";
}

export function QueueSection({ queue, tasks }: { queue: Section<CairnQueueItem[]>; tasks: CairnTask[] }) {
  if (!queue.ok) {
    return (
      <LedgerSection id="ledger-queue" title="Antrean PR">
        <InlineError error={queue.error} what="Antrean" />
      </LedgerSection>
    );
  }
  const rows = queueRows(queue.data, tasks);
  return (
    <LedgerSection id="ledger-queue" title="Antrean PR" count={rows.length}>
      {rows.length === 0 ? (
        <EmptyNote>Antrean kosong.</EmptyNote>
      ) : (
        <ol className="flex flex-col gap-0.5">
          {rows.map(({ item, judul, chain, compareUrl }) => (
            <li key={item.task} className={ROW_CLASS} data-pixel="card">
              <div className="flex w-full items-center gap-2">
                <span className="min-w-0 flex-1 truncate text-sm font-semibold text-text-primary">
                  {judul !== null ? teksAman(judul) : item.task}
                </span>
                <Pill tone={QUEUE_TONE[item.status]}>{QUEUE_STATUS_LABEL[item.status]}</Pill>
                <span className="shrink-0 font-mono text-[11px] text-text-tertiary">{item.task}</span>
              </div>
              <p className="flex w-full min-w-0 items-center gap-1 font-mono text-[12px] text-text-secondary">
                <span className="truncate">
                  {teksAman(item.repo)}:{teksAman(item.branch)} → {teksAman(item.base)}
                </span>
                {compareUrl && (
                  <a
                    href={compareUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={`Bandingkan ${teksAman(item.branch)} di GitHub`}
                    className="touch-hit -my-1 shrink-0 rounded p-1 text-text-tertiary hover:text-text-primary"
                  >
                    <ExternalLink className="size-3.5" aria-hidden />
                  </a>
                )}
              </p>
              {item.status === "halted" && (
                <p className="text-[12px] whitespace-pre-line break-words text-status-error [overflow-wrap:anywhere]">
                  {item.halted_by ? `Ikut terhenti karena ${teksAman(item.halted_by)}` : "Terhenti"}
                  {item.alasan && !item.halted_by ? `: ${paragrafAman(item.alasan)}` : ""}
                </p>
              )}
              {chain.length > 0 && (
                <p className="flex flex-wrap items-center gap-x-1 text-[12px]" aria-label="Rantai dependensi">
                  <span className="text-text-tertiary">Bergantung:</span>
                  {chain.map((c, i) => (
                    <span key={c.task} className="flex items-center gap-1">
                      <span className={cn("font-mono", linkTone(c.status))} title={c.judul !== null ? teksAman(c.judul) : undefined}>
                        {c.task} {c.status === "merged" ? "✓" : `(${c.status})`}
                      </span>
                      {i < chain.length - 1 && <span className="text-text-tertiary">→</span>}
                    </span>
                  ))}
                  <span className="text-text-tertiary">→ {item.task}</span>
                </p>
              )}
            </li>
          ))}
        </ol>
      )}
    </LedgerSection>
  );
}
