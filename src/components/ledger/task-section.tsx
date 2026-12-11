"use client";

import { EmptyNote, LedgerSection, Pill, ROW_CLASS, type Tone } from "@/components/ledger/ledger-bits";
import { teksAman } from "@/lib/ledger/escape";
import { bisaDitutup } from "@/lib/ledger/task-cancel";
import type { CairnProject, CairnTask, StatusTask } from "@/lib/ledger/types";
import { TASK_STATUS_LABEL, taskGroups } from "@/lib/ledger/view";

const TONE: Partial<Record<StatusTask, Tone>> = { blocked: "danger", review: "info", build: "info" };

const label = (s: string) => (Object.hasOwn(TASK_STATUS_LABEL, s) ? TASK_STATUS_LABEL[s as StatusTask] : teksAman(s));

/**
 * Task aktif (belum merged/dibatalkan) dengan tombol "Tutup task", dan daftar terpisah task yang sudah
 * dibatalkan beserta alasannya (terlipat). Task merged tidak ditampilkan.
 */
export function TaskSection({
  tasks,
  projects,
  canClose,
  onClose,
}: {
  tasks: CairnTask[];
  projects: CairnProject[];
  /** False saat data basi/gagal: tombol tutup nonaktif. */
  canClose: boolean;
  onClose: (row: { task: CairnTask; proyek: string }) => void;
}) {
  const { aktif, dibatalkan } = taskGroups(tasks, projects);
  return (
    <LedgerSection id="ledger-tasks" title="Task aktif" count={aktif.length}>
      {aktif.length === 0 ? (
        <EmptyNote>Tidak ada task aktif.</EmptyNote>
      ) : (
        <ul className="flex flex-col gap-0.5">
          {aktif.map(({ task, proyek }) => (
            <li key={task.id} className={ROW_CLASS} data-pixel="card" data-testid={`task-${task.id}`}>
              <div className="flex w-full items-center gap-2">
                <span className="min-w-0 flex-1 truncate text-sm font-semibold text-text-primary">{teksAman(task.judul) || task.id}</span>
                <Pill tone={TONE[task.status] ?? "neutral"}>{label(task.status)}</Pill>
                <span className="shrink-0 font-mono text-[11px] text-text-tertiary">{task.id}</span>
              </div>
              <div className="flex w-full items-center gap-2">
                <span className="min-w-0 flex-1 truncate text-[12px] text-text-secondary">
                  {teksAman(proyek)} · {teksAman(task.repo)}
                </span>
                {bisaDitutup(task) && (
                  <button
                    type="button"
                    disabled={!canClose}
                    onClick={() => onClose({ task, proyek })}
                    aria-label={`Tutup task ${task.id}`}
                    className="-my-1 min-h-11 shrink-0 rounded-[8px] bg-surface-3 px-3 text-[12px] font-medium text-text-primary touch-manipulation hover:bg-surface-2 disabled:opacity-50"
                  >
                    Tutup task
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {dibatalkan.length > 0 && (
        <details className="group mt-1 rounded-[10px] bg-surface-2/40" data-testid="task-dibatalkan">
          <summary className="flex min-h-11 cursor-pointer items-center gap-2 px-3 text-[12px] font-medium text-text-secondary">
            Dibatalkan <span className="tabular-nums">{dibatalkan.length}</span>
          </summary>
          <ul className="flex flex-col gap-0.5 pb-1">
            {dibatalkan.map(({ task, proyek }) => (
              <li key={task.id} className={ROW_CLASS}>
                <div className="flex w-full items-center gap-2">
                  <span className="min-w-0 flex-1 truncate text-[13px] text-text-secondary line-through decoration-text-tertiary">
                    {teksAman(task.judul) || task.id}
                  </span>
                  <span className="shrink-0 font-mono text-[11px] text-text-tertiary">{task.id}</span>
                </div>
                <p className="w-full text-[12px] break-words text-text-secondary [overflow-wrap:anywhere]">
                  {teksAman(proyek)} · Alasan: {teksAman(task.alasan_dibatalkan) || "(tidak ada)"}
                </p>
              </li>
            ))}
          </ul>
        </details>
      )}
    </LedgerSection>
  );
}
