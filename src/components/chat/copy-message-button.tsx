"use client";

import { useState } from "react";
import { Check, Copy } from "lucide-react";

import { redactSecretsForCopy } from "@/lib/secret-markers";
import { Button } from "@/components/ui/button";

const COPIED_RESET_MS = 2000;

/**
 * Copies an assistant message's raw markdown. Sits at the top-right of the
 * message; always visible on coarse pointers, on hover otherwise.
 */
export function CopyMessageButton({
  getMarkdown,
  onCopied,
}: {
  getMarkdown: () => string;
  onCopied?: () => void;
}) {
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    try {
      // Secret values never leave via message-level copy: masked cards keep
      // their values behind the password flow, not a silent copy.
      await navigator.clipboard.writeText(redactSecretsForCopy(getMarkdown()));
      setCopied(true);
      onCopied?.();
      window.setTimeout(() => setCopied(false), COPIED_RESET_MS);
    } catch {
      // Clipboard unavailable — ignore in mock mode.
    }
  };

  return (
    <Button
      variant="ghost"
      size="icon-xs"
      aria-label={copied ? "Copied" : "Copy message as markdown"}
      title="Copy message"
      onClick={copy}
      className="text-text-tertiary opacity-0 transition-opacity group-hover/message:opacity-100 group-focus-within/message:opacity-100 hover:text-text-primary [@media(pointer:coarse)]:opacity-60"
    >
      {copied ? <Check className="text-status-connected" /> : <Copy />}
    </Button>
  );
}
