"use client";

import { useState } from "react";
import { Check, Copy, FileCode, WrapText } from "lucide-react";

import type { CodeSample } from "@/lib/mock";
import type { DecoratedCodeSample } from "@/lib/shiki-server";
import { copyPlain, tapCopyBlocked } from "@/lib/tap-copy";
import { Button } from "@/components/ui/button";

const COPIED_RESET_MS = 2000;

function plainCode(code: CodeSample): string {
  return code.lines.map((line) => line.tokens.map((t) => t.text).join("")).join("\n");
}

export function CodeHeader({
  file,
  lang,
  wrap,
  onToggleWrap,
  onCopy,
  copied,
  controls = true,
}: {
  file: string;
  lang: string;
  wrap: boolean;
  onToggleWrap: () => void;
  onCopy: () => void;
  copied: boolean;
  controls?: boolean;
}) {
  return (
    <div className="flex h-9 shrink-0 items-center justify-between border-b border-border pr-2 pl-3">
      <div className="flex min-w-0 items-center gap-2">
        <FileCode className="size-3.5 shrink-0 text-text-tertiary" aria-hidden />
        <span className="truncate font-mono text-xs text-text-primary">{file}</span>
        <span className="shrink-0 text-[11px] text-text-tertiary">{lang}</span>
      </div>
      {controls && (
        <div className="flex shrink-0 items-center gap-1">
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="Toggle line wrap"
            aria-pressed={wrap}
            onClick={onToggleWrap}
          >
            <WrapText className={wrap ? "text-text-primary" : "text-text-tertiary"} />
          </Button>
          <Button
            variant="ghost"
            size="xs"
            onClick={onCopy}
            className="h-[26px] gap-1.5 rounded-md px-2 text-xs text-text-secondary hover:text-text-primary"
          >
            {copied ? (
              <Check className="size-3.5" aria-hidden />
            ) : (
              <Copy className="size-3.5" aria-hidden />
            )}
            {copied ? "Copied" : "Copy"}
          </Button>
        </div>
      )}
    </div>
  );
}

/**
 * Static code block — body comes pre-highlighted (shiki, server-rendered).
 */
export function CodeBlock({ code }: { code: DecoratedCodeSample }) {
  const [copied, setCopied] = useState(false);
  const [wrap, setWrap] = useState(false);

  const copy = async () => {
    // copyPlain adds the shared "Tersalin" toast + haptic feedback.
    const ok = await copyPlain(plainCode(code));
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), COPIED_RESET_MS);
    }
  };

  // scheme-dark: shiki bakes dark-theme colours into the HTML, so the block
  // keeps the dark token set in Terang too (a dark code card on paper).
  return (
    <div className="scheme-dark w-full overflow-hidden rounded-[10px] border border-border bg-code-bg">
      <CodeHeader
        file={code.file}
        lang={code.lang}
        wrap={wrap}
        onToggleWrap={() => setWrap((v) => !v)}
        onCopy={copy}
        copied={copied}
      />
      <div
        className={`code-body cursor-pointer p-3 ${wrap ? "wrap" : ""}`}
        onClick={(event) => {
          // Tap body = copy whole block; long-press stays native selection.
          if (tapCopyBlocked(event.target)) return;
          void copy();
        }}
        // Pre-highlighted server-side; content is our own mock source.
        dangerouslySetInnerHTML={{ __html: code.html }}
      />
    </div>
  );
}

/**
 * Partial code block used while the mock stream is running: plain mono
 * body with a blinking orange caret. Wraps, never breaks layout.
 */
export function StreamingCodeBlock({
  code,
  text,
}: {
  code: Pick<CodeSample, "file" | "lang">;
  text: string;
}) {
  return (
    <div className="w-full overflow-hidden rounded-[10px] border border-border bg-code-bg">
      <CodeHeader
        file={code.file}
        lang={code.lang}
        wrap
        onToggleWrap={() => {}}
        onCopy={() => {}}
        copied={false}
        controls={false}
      />
      <pre className="overflow-hidden p-3 font-mono text-[13px] leading-5 whitespace-pre-wrap break-words text-code-default">
        {text}
        <span
          aria-hidden
          className="ml-0.5 inline-block h-[15px] w-[7px] translate-y-[2px] animate-pulse rounded-[1px] bg-primary"
        />
      </pre>
    </div>
  );
}
