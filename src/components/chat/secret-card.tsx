"use client";

import { useState } from "react";
import { Check, Eye, EyeOff, Lock, ShieldCheck } from "lucide-react";

import type { SecretData } from "@/lib/mock";
import { postVaultSecret } from "@/lib/gateway/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

/**
 * Secret request card (frame mobile-secret). The value lives only in local
 * component state — it is never echoed into the message list. Submitting
 * performs a stub POST (console.log).
 */
export function SecretCard({ secret }: { secret: SecretData }) {
  const [value, setValue] = useState("");
  const [visible, setVisible] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!value.trim()) return;

    // Real vault route: stores out of band (file mode 600 or hermes vault CLI).
    // The value never enters a transcript, log, or console.
    setSubmitting(true);
    setError(null);
    const result = await postVaultSecret(secret.vaultKey, value);
    setSubmitting(false);
    if (!result.ok) {
      setError("Could not store the credential — try again.");
      return;
    }

    setValue("");
    setVisible(false);
    setSubmitted(true);
  };

  return (
    <div className="flex w-full flex-col gap-3.5 rounded-[12px] border border-border bg-surface-1 p-4">
      <div className="flex items-center gap-2.5">
        <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-accent-muted text-accent-ink">
          <Lock className="size-[15px]" aria-hidden />
        </span>
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="text-[11px] font-semibold text-text-tertiary uppercase">
            {secret.kicker}
          </span>
          <span className="truncate text-[15px] font-semibold text-text-primary">
            {secret.title}
          </span>
        </div>
      </div>

      {submitted ? (
        <div
          role="status"
          className="flex h-11 items-center gap-2 rounded-[10px] border border-status-connected/40 bg-status-connected/5 px-3 text-[13px] text-status-connected"
        >
          <Check className="size-4 shrink-0" aria-hidden />
          Received — sent to your agent, not stored in the transcript.
        </div>
      ) : (
        <form onSubmit={submit} className="flex w-full flex-col gap-3">
          <div className="flex h-11 items-center gap-2.5 rounded-[10px] border border-border-strong bg-code-bg pr-1.5 pl-3.5 focus-within:border-text-tertiary">
            <Input
              type={visible ? "text" : "password"}
              value={value}
              onChange={(event) => setValue(event.target.value)}
              placeholder={secret.placeholder ?? "••••••••••••••••"}
              autoComplete="off"
              spellCheck={false}
              aria-label={secret.title}
              className="h-full min-w-0 flex-1 rounded-none border-0 bg-transparent px-0 font-mono text-[15px] tracking-[1px] shadow-none placeholder:tracking-normal placeholder:text-text-tertiary focus-visible:border-0 focus-visible:ring-0 dark:bg-transparent"
            />
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              onClick={() => setVisible((v) => !v)}
              aria-label={visible ? "Hide value" : "Show value"}
              aria-pressed={visible}
              className="shrink-0"
            >
              {visible ? (
                <EyeOff className="text-text-secondary" />
              ) : (
                <Eye className="text-text-secondary" />
              )}
            </Button>
          </div>
          <p className="flex items-start gap-1.5 text-xs leading-[17px] text-text-tertiary">
            <ShieldCheck className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            {secret.caption}
          </p>
          {error && <p className="text-[11px] text-status-error">{error}</p>}
          <Button
            type="submit"
            disabled={!value.trim() || submitting}
            className="h-[42px] w-full rounded-[10px] bg-primary text-[15px] font-semibold text-on-accent hover:bg-accent-hover disabled:opacity-100 disabled:bg-surface-3 disabled:text-text-tertiary"
          >
            {submitting ? "Storing…" : "Submit"}
          </Button>
        </form>
      )}
    </div>
  );
}
