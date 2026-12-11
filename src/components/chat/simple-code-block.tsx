"use client";

import { useState } from "react";

import { CodeHeader } from "@/components/chat/code-block";
import { copyPlain, tapCopyBlocked } from "@/lib/tap-copy";

/**
 * Shiki-free code block used inside live assistant markdown (fenced code that
 * was never seen at build time). Same header/copy/wrap UX as the static
 * CodeBlock; body renders plain mono text.
 */
export function SimpleCodeBlock({
  code,
  lang,
}: {
  code: string;
  lang?: string;
}) {
  const [copied, setCopied] = useState(false);
  const [wrap, setWrap] = useState(false);

  const copy = async () => {
    // copyPlain adds the shared "Tersalin" toast + haptic feedback.
    const ok = await copyPlain(code);
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    }
  };

  return (
    <div className="w-full overflow-hidden rounded-[10px] border border-border bg-code-bg">
      <CodeHeader
        file="snippet"
        lang={lang ?? "text"}
        wrap={wrap}
        onToggleWrap={() => setWrap((v) => !v)}
        onCopy={copy}
        copied={copied}
      />
      <pre
        onClick={(event) => {
          // Tap body = copy whole block; long-press stays native selection.
          if (tapCopyBlocked(event.target)) return;
          void copy();
        }}
        className={`cursor-pointer overflow-x-auto p-3 font-mono text-[13px] leading-5 text-code-default ${
          wrap ? "whitespace-pre-wrap break-words" : "whitespace-pre"
        }`}
      >
        <code>{code}</code>
      </pre>
    </div>
  );
}
