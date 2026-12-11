"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { splitSnippet, type SearchHit } from "@/lib/search";
import { cn } from "cn";

/**
 * "In messages" results under the title filter: gateway full-text search,
 * debounced, stale responses dropped.
 */
export function ContentSearchResults({ query, className }: { query: string; className?: string }) {
  const q = query.trim();
  const [state, setState] = useState<{ q: string; hits: SearchHit[]; failed: boolean } | null>(null);

  useEffect(() => {
    if (q.length < 2) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      fetch(`/api/gw/search?q=${encodeURIComponent(q)}`, { signal: controller.signal, cache: "no-store" })
        .then((response) => response.json() as Promise<{ ok: boolean; hits?: SearchHit[] }>)
        .then((data) => setState({ q, hits: data.ok ? (data.hits ?? []) : [], failed: !data.ok }))
        .catch((error: unknown) => {
          if ((error as Error).name !== "AbortError") setState({ q, hits: [], failed: true });
        });
    }, 300);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [q]);

  if (q.length < 2) return null;
  const ready = state?.q === q;

  return (
    <section aria-label="Hasil di isi percakapan" className={cn("mt-3 flex flex-col gap-0.5", className)}>
      <h2 className="px-2 pb-1 text-[11px] font-semibold tracking-wide text-text-tertiary uppercase">
        Di isi percakapan
      </h2>
      {!ready ? (
        <p className="px-2 py-2 text-[13px] text-text-tertiary" role="status">
          Mencari…
        </p>
      ) : state.failed ? (
        <p className="px-2 py-2 text-[13px] text-text-tertiary" role="status">
          Pencarian tidak tersedia saat ini.
        </p>
      ) : state.hits.length === 0 ? (
        <p className="px-2 py-2 text-[13px] text-text-tertiary" role="status">
          Tidak ada pesan yang cocok.
        </p>
      ) : (
        state.hits.map((hit) => (
          <Link
            key={hit.sessionId}
            href={`/s/${hit.sessionId}`}
            className="flex min-h-11 flex-col gap-0.5 rounded-[10px] px-2 py-2 hover:bg-surface-2 focus-visible:bg-surface-2 focus-visible:outline-none"
          >
            <span className="truncate text-sm font-medium text-text-primary">{hit.title}</span>
            <span className="line-clamp-2 text-[13px] text-text-secondary">
              {splitSnippet(hit.snippet).map((part, index) =>
                part.hit ? (
                  <mark key={index} className="rounded-[3px] bg-accent-brand/20 px-0.5 text-text-primary">
                    {part.text}
                  </mark>
                ) : (
                  <span key={index}>{part.text}</span>
                )
              )}
            </span>
          </Link>
        ))
      )}
    </section>
  );
}
