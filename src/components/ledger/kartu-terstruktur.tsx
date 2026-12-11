"use client";

import { ExternalLink } from "lucide-react";

import { cn } from "cn";
import { Pill } from "@/components/ledger/ledger-bits";
import { peranLabel, type ApprovalCard as Card } from "@/lib/ledger/card";
import type { AnakTampil, CakupanTampil, StatusWarisan, StrukturKartu } from "@/lib/ledger/kartu-seneschal";

/**
 * Kunci terstruktur kartu Seneschal (ML): spec (kriteria + rencana), kontrak
 * (cakupan + snapshot anak Cairn), sensitif (PR, SHA, berkas per SHA, diffstat,
 * bukti review/CI). Semua teks sudah di-escape di kartu-seneschal.ts dan
 * dirender sebagai teks; satu-satunya tautan = `tautanDiff` yang tervalidasi.
 */

const TEKS = "whitespace-pre-line break-words [overflow-wrap:anywhere]";
const MONO = "font-mono text-[12px] break-all";

function Judul({ children }: { children: React.ReactNode }) {
  return <p className="text-[11px] font-semibold tracking-wide text-text-tertiary uppercase">{children}</p>;
}

function Cakupan({ c }: { c: CakupanTampil }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <ul className="flex min-w-0 flex-col gap-0.5">
        {c.berkas.map((b, i) => (
          <li key={i} className={MONO}>
            {b}
          </li>
        ))}
      </ul>
      <p className="text-[12px] text-text-secondary">
        maks {c.maksBaris} baris di luar lockfile/tes{c.bawaan && " (bawaan)"}
      </p>
    </div>
  );
}

const WARISAN: Record<StatusWarisan, { label: string; tone: "ok" | "neutral" | "danger" }> = {
  mewarisi: { label: "mewarisi", tone: "ok" },
  merged: { label: "merged, tidak mewarisi", tone: "neutral" },
  dicabut: { label: "warisan dicabut", tone: "danger" },
  "tak-ditemukan": { label: "task tak ditemukan", tone: "danger" },
  "induk-beda": { label: "induk task berbeda", tone: "danger" },
};

function Anak({ a }: { a: AnakTampil }) {
  const w = WARISAN[a.warisan];
  return (
    <li data-testid="anak" data-warisan={a.warisan} className="flex min-w-0 flex-col gap-1 rounded-[8px] bg-surface-2 px-2.5 py-2">
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <span className="font-mono text-[12px]">{a.task}</span>
        <span className={cn("min-w-0 flex-1 text-[13px]", TEKS)}>{a.judul}</span>
        <Pill tone={w.tone}>{w.label}</Pill>
      </div>
      <Cakupan c={a.cakupan} />
    </li>
  );
}

function Spec({ s }: { s: Extract<StrukturKartu, { kind: "spec" }> }) {
  return (
    <>
      <div className="flex flex-col gap-1">
        <Judul>Kriteria penerimaan</Judul>
        <ol data-testid="kriteria" className="flex list-decimal flex-col gap-0.5 pl-5 text-[13px]">
          {s.kriteria.map((k, i) => (
            <li key={i} className={TEKS}>
              {k}
            </li>
          ))}
        </ol>
      </div>
      {s.rencana && (
        <div data-testid="rencana" className="flex flex-col gap-1">
          <Judul>Rencana perencana (data agent, di-escape)</Judul>
          <p className={cn("text-[13px]", TEKS)}>
            <span className="text-text-tertiary">Judul: </span>
            {s.rencana.judul}
            {s.rencana.sensitif && (
              <Pill tone="danger" className="ml-1.5 align-middle">
                mungkin menyentuh area sensitif
              </Pill>
            )}
          </p>
          <p className={cn("text-[13px]", TEKS)}>
            <span className="text-text-tertiary">Ringkasan: </span>
            {s.rencana.ringkasan}
          </p>
          {s.rencana.anak.length > 0 && (
            <ul className="flex flex-col gap-1">
              {s.rencana.anak.map((a) => (
                <li key={a.task} className="flex min-w-0 flex-col gap-0.5 rounded-[8px] bg-surface-2 px-2.5 py-2 text-[13px]">
                  <span className={TEKS}>
                    <span className="font-mono text-[12px]">{a.task}</span> {a.judul}
                    {a.sensitif && (
                      <Pill tone="danger" className="ml-1.5 align-middle">
                        sensitif?
                      </Pill>
                    )}
                  </span>
                  <ol className="flex list-decimal flex-col gap-0.5 pl-5">
                    {a.kriteria.map((k, i) => (
                      <li key={i} className={TEKS}>
                        {k}
                      </li>
                    ))}
                  </ol>
                </li>
              ))}
            </ul>
          )}
          <p className={cn("text-[11px] text-text-tertiary", TEKS)}>
            sesi {s.rencana.bukti.sesi} · basis <span className="font-mono">{s.rencana.bukti.basis.slice(0, 12)}</span> · brief{" "}
            <span className="font-mono">{s.rencana.bukti.hashBrief}</span>
          </p>
        </div>
      )}
    </>
  );
}

function Kontrak({ s }: { s: Extract<StrukturKartu, { kind: "kontrak" }> }) {
  return (
    <>
      <div className="flex flex-col gap-1">
        <Judul>Cakupan</Judul>
        <Cakupan c={s.cakupan} />
      </div>
      <div className="flex flex-col gap-1">
        <Judul>Anak yang mewarisi (snapshot Cairn)</Judul>
        {s.snapshot === "tanpa-snapshot" ? (
          <p className="text-[13px] text-text-secondary">Tanpa snapshot (approval lama): tidak ada anak yang mewarisi.</p>
        ) : s.anak.length === 0 ? (
          <p className="text-[13px] text-text-secondary">Tidak ada anak.</p>
        ) : (
          <ul data-testid="snapshot-anak" className="flex flex-col gap-1">
            {s.anak.map((a) => (
              <Anak key={a.task} a={a} />
            ))}
          </ul>
        )}
      </div>
    </>
  );
}

function Sensitif({ s }: { s: Extract<StrukturKartu, { kind: "sensitif" }> }) {
  return (
    <>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-0.5 text-[13px]">
        <dt className="text-text-tertiary">PR</dt>
        <dd className="font-mono text-[12px]">#{s.pr}</dd>
        <dt className="text-text-tertiary">Head</dt>
        <dd data-testid="head-sha" className={MONO}>
          {s.headSha}
        </dd>
        <dt className="text-text-tertiary">Basis</dt>
        <dd className={MONO}>{s.basisSha}</dd>
        <dt className="text-text-tertiary">Diff</dt>
        <dd>
          <a
            href={s.tautanDiff}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-accent-ink underline-offset-2 hover:underline"
          >
            Bandingkan di GitHub <ExternalLink className="size-3" aria-hidden />
          </a>
        </dd>
      </dl>
      <div className="flex flex-col gap-1">
        <Judul>
          Berkas sensitif pada <span className="font-mono normal-case">{s.headSha.slice(0, 12)}</span> ({s.berkas.length})
        </Judul>
        <ul data-testid="berkas-sensitif" className="flex flex-col gap-1">
          {s.berkas.map((b) => (
            <li key={b.path} className="flex min-w-0 flex-col gap-0.5 rounded-[8px] bg-surface-2 px-2.5 py-1.5">
              <span className={MONO}>
                {b.status} {b.path}
              </span>
              <span className="flex flex-wrap items-center gap-1.5 text-[12px] text-text-secondary">
                <span className="font-mono">
                  {b.modeLama} → {b.modeBaru}
                </span>
                <span className="font-mono">
                  +{b.tambah} −{b.hapus}
                </span>
                {b.aneh.length > 0 && <Pill tone="danger">⚠ aneh: {b.aneh.join(", ")}</Pill>}
              </span>
            </li>
          ))}
        </ul>
      </div>
      <details className="text-[12px]">
        <summary className="cursor-pointer text-text-secondary">Diffstat</summary>
        <pre className="mt-1 max-h-64 overflow-auto rounded-[8px] bg-surface-2 p-2 font-mono text-[11px] whitespace-pre-wrap [overflow-wrap:anywhere]">
          {s.diffstat}
        </pre>
      </details>
      <p className={cn("text-[11px] text-text-tertiary", TEKS)}>
        Review AMAN: sesi {s.review.sesi}, brief <span className="font-mono">{s.review.hashBrief}</span>, SHA{" "}
        <span className="font-mono">{s.review.sha.slice(0, 12)}</span> · CI:{" "}
        {s.ci.map((c) => `${c.nama} (run ${c.run}, attempt ${c.attempt}, job ${c.job})`).join("; ")}
      </p>
    </>
  );
}

export function KartuTerstruktur({ card }: { card: Card }) {
  const s = card.struktur;
  if (s.kind === "umum" || s.kind === "tak-dikenal") return null;
  const bukanDaemon = card.peran !== "system";
  return (
    <section
      aria-label="Kunci terstruktur kartu"
      data-testid="terstruktur"
      data-jenis={s.kind}
      className="flex min-w-0 flex-col gap-2.5 rounded-[8px] border border-border px-2.5 py-2"
    >
      <p className="flex flex-wrap items-center gap-1.5 text-[11px] text-text-tertiary">
        <span className="font-semibold tracking-wide uppercase">Kunci terstruktur</span>
        {bukanDaemon ? (
          <Pill tone="danger">dibuat {peranLabel(card.peran)}, bukan daemon: gerbang Seneschal tidak memercayainya</Pill>
        ) : (
          <Pill tone="ok">dibuat daemon (system)</Pill>
        )}
      </p>
      {s.kind === "spec" && <Spec s={s} />}
      {s.kind === "kontrak" && <Kontrak s={s} />}
      {s.kind === "sensitif" && <Sensitif s={s} />}
    </section>
  );
}
