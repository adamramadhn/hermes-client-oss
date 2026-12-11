"use client";

import { EmptyNote, InlineError, LedgerSection, Pill, ROW_CLASS } from "@/components/ledger/ledger-bits";
import { paragrafAman, teksAman } from "@/lib/ledger/escape";
import type { Section, CairnPending, CairnProject, CairnTask } from "@/lib/ledger/types";
import { groupPending, type PendingRow } from "@/lib/ledger/view";

function Marks({ row }: { row: PendingRow }) {
  const m = row.mark;
  return (
    <span className="flex flex-wrap items-center gap-1">
      {m.kind === "rilis" &&
        (m.waived ? <Pill tone="ok">Rilis di-waive</Pill> : <Pill tone="attention">Menahan rilis</Pill>)}
      {m.kind === "task" && m.taskDibatalkan && <Pill>Task {m.task} dibatalkan · tidak menahan</Pill>}
      {m.kind === "task" && !m.taskDibatalkan && (
        <>
          {m.waivedTask ? (
            <Pill tone="ok">Di-waive untuk {m.task}</Pill>
          ) : (
            <Pill tone="danger" className="max-w-full truncate">
              Menahan review {m.task}
              {m.taskJudul ? ` · ${teksAman(m.taskJudul)}` : ""}
            </Pill>
          )}
          {m.waivedRilis ? <Pill tone="ok">Rilis di-waive</Pill> : <Pill tone="attention">Menahan rilis</Pill>}
        </>
      )}
      {m.kind === "none" && <Pill>Tidak menahan</Pill>}
      {m.kind === "unknown" && <Pill className="max-w-full truncate">blocking_for: {teksAman(m.raw)}</Pill>}
    </span>
  );
}

export function PendingSection({
  pending,
  projects,
  tasks,
}: {
  pending: Section<CairnPending[]>;
  projects: CairnProject[];
  tasks: CairnTask[];
}) {
  if (!pending.ok) {
    return (
      <LedgerSection id="ledger-pending" title="Pending terbuka">
        <InlineError error={pending.error} what="Pending" />
      </LedgerSection>
    );
  }
  const groups = groupPending(pending.data, projects, tasks);
  const total = groups.reduce((n, g) => n + g.rows.length, 0);
  return (
    <LedgerSection id="ledger-pending" title="Pending terbuka" count={total}>
      {groups.length === 0 ? (
        <EmptyNote>Tidak ada pending terbuka.</EmptyNote>
      ) : (
        groups.map((g) => (
          <div key={g.project} className="flex flex-col gap-0.5">
            <h3 className="px-3 pt-1 text-[13px] font-semibold break-words text-text-secondary [overflow-wrap:anywhere]">
              {teksAman(g.nama)}{" "}
              <span className="font-normal text-text-tertiary">
                · {g.rows.filter((r) => r.holdsRelease).length} menahan rilis
              </span>
            </h3>
            <ul className="flex flex-col gap-0.5">
              {g.rows.map((row) => (
                <li key={row.pending.id} id={row.pending.id} className={ROW_CLASS} data-pixel="card">
                  <div className="flex w-full items-center gap-2">
                    <span className="min-w-0 flex-1 truncate text-sm font-semibold text-text-primary">{teksAman(row.pending.judul)}</span>
                    <span className="shrink-0 font-mono text-[11px] text-text-tertiary">{row.pending.id}</span>
                  </div>
                  <p className="w-full text-[13px] leading-snug whitespace-pre-line break-words text-text-secondary [overflow-wrap:anywhere]">
                    {paragrafAman(row.pending.alasan)}
                  </p>
                  <Marks row={row} />
                </li>
              ))}
            </ul>
          </div>
        ))
      )}
    </LedgerSection>
  );
}
