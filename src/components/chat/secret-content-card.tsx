"use client";

import { useEffect, useState } from "react";
import { Check, Copy, Eye, Lock, LockOpen } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  PASS_MIN_LENGTH,
  SECRET_PASS_CHANGED_EVENT,
  authCooldownRemaining,
  hasPass,
  setSecretPass,
  verifyPass,
} from "@/lib/secret-pass";
import { copyPlain, tapCopyBlocked } from "@/lib/tap-copy";

/**
 * Kartu info sensitif untuk respons assistant (block `%%..%%` inline →
 * SecretInlineChip). Masked: surface gelap + ikon lock + placeholder blur +
 * label "Informasi sensitif — ketuk untuk buka". Tap → dialog password;
 * benar → reveal (mono terlihat + Copy aktif + aksi Kunci); salah → error +
 * shake; 5× gagal → cooldown 30 detik. Reveal di-memory saja (reset saat
 * reload — tidak pernah persist).
 *
 * Streaming: kartu pending (`complete=false`) langsung tampil ter-mask
 * "menerima…" — konten secret tidak pernah tampil plaintext sedetik pun.
 */

const SHAKE_KEYFRAMES = `@keyframes secret-shake {
  0%, 100% { transform: translateX(0); }
  20% { transform: translateX(-6px); }
  40% { transform: translateX(5px); }
  60% { transform: translateX(-3px); }
  80% { transform: translateX(2px); }
}`;

/** Reveal in-memory per nilai — bertahan lintas mount (streaming→persisted),
 * hilang saat reload. Bukan persist: tidak disimpan di mana pun. */
const revealedValues = new Set<string>();

function useHasPass(): boolean {
  const [has, setHas] = useState(false);
  useEffect(() => {
    const sync = () => setHas(hasPass());
    sync();
    window.addEventListener(SECRET_PASS_CHANGED_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(SECRET_PASS_CHANGED_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);
  return has;
}

function useSecretReveal(value: string) {
  const [revealed, setRevealedState] = useState(() => revealedValues.has(value));
  const [dialogOpen, setDialogOpen] = useState(false);

  const setRevealed = (next: boolean) => {
    if (next) revealedValues.add(value);
    else revealedValues.delete(value);
    setRevealedState(next);
  };

  return {
    revealed,
    dialogOpen,
    openDialog: () => setDialogOpen(true),
    closeDialog: () => setDialogOpen(false),
    unlock: () => {
      setRevealed(true);
      setDialogOpen(false);
    },
    lock: () => setRevealed(false),
  };
}

/** Dialog password: pasang (bila belum ada) atau verifikasi → unlock. */
export function SecretUnlockDialog({
  open,
  onOpenChange,
  onUnlocked,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onUnlocked: () => void;
}) {
  const hasPassHash = useHasPass();
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [shaking, setShaking] = useState(false);
  const [cooldownSec, setCooldownSec] = useState(0);
  const [busy, setBusy] = useState(false);

  // Fresh state setiap dialog dibuka; cooldown dari sesi sebelumnya tetap
  // berlaku (limiter global di lib/secret-pass).
  useEffect(() => {
    if (!open) return;
    setValue("");
    setError(null);
    const remaining = authCooldownRemaining();
    setCooldownSec(remaining > 0 ? Math.ceil(remaining / 1000) : 0);
  }, [open, hasPassHash]);

  useEffect(() => {
    if (cooldownSec <= 0) return;
    const timer = window.setTimeout(() => setCooldownSec((s) => s - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [cooldownSec]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy || cooldownSec > 0 || !value) return;
    setBusy(true);
    setError(null);
    try {
      if (!hasPassHash) {
        // Belum ada kata sandi → pasang inline (paling sedikit langkah),
        // lalu langsung buka kartu ini.
        if (value.length < PASS_MIN_LENGTH) {
          setError(`Minimal ${PASS_MIN_LENGTH} karakter.`);
          return;
        }
        const result = await setSecretPass(value);
        if (!result.ok) {
          setError("Gagal menyimpan kata sandi di perangkat ini.");
          return;
        }
        onUnlocked();
        onOpenChange(false);
        return;
      }
      if (await verifyPass(value)) {
        onUnlocked();
        onOpenChange(false);
        return;
      }
      const remaining = authCooldownRemaining();
      if (remaining > 0) {
        setCooldownSec(Math.ceil(remaining / 1000));
        setError("Terlalu banyak percobaan gagal.");
      } else {
        setError("Kata sandi salah.");
        setShaking(true);
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="gap-3">
        <DialogHeader>
          <DialogTitle className="text-[15px] text-text-primary">
            {hasPassHash ? "Buka info sensitif" : "Pasang kata sandi"}
          </DialogTitle>
          <DialogDescription className="text-[12px] leading-[18px] text-text-tertiary">
            {hasPassHash
              ? "Masukkan kata sandi untuk menampilkan nilai ini."
              : `Info sensitif butuh kata sandi tampilan (min. ${PASS_MIN_LENGTH} karakter). Hanya hash yang disimpan di perangkat ini.`}
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={submit}
          onAnimationEnd={() => setShaking(false)}
          className={`flex flex-col gap-2.5 ${shaking ? "animate-[secret-shake_0.3s_ease-in-out]" : ""}`}
        >
          <Input
            type="password"
            value={value}
            onChange={(event) => setValue(event.target.value)}
            placeholder={hasPassHash ? "Kata sandi" : `Kata sandi baru (min. ${PASS_MIN_LENGTH} karakter)`}
            autoComplete="off"
            autoFocus
            disabled={cooldownSec > 0 || busy}
            aria-label="Kata sandi"
            className="h-10 bg-code-bg font-mono"
          />
          {error && (
            <p role="alert" className="text-xs text-status-error">
              {error}
            </p>
          )}
          {cooldownSec > 0 && (
            <p className="text-xs text-text-tertiary">Tunggu {cooldownSec} detik…</p>
          )}
          <Button
            type="submit"
            disabled={!value || cooldownSec > 0 || busy}
            className="h-10 w-full rounded-[10px] bg-primary text-[14px] font-semibold text-on-accent hover:bg-accent-hover disabled:bg-surface-3 disabled:text-text-tertiary disabled:opacity-100"
          >
            {hasPassHash ? "Buka" : "Simpan & buka"}
          </Button>
        </form>
        <style>{SHAKE_KEYFRAMES}</style>
      </DialogContent>
    </Dialog>
  );
}

/** Placeholder bar (blur) untuk kartu masked. */
function MaskBars() {
  return (
    <span aria-hidden className="flex items-center gap-1.5">
      <span className="h-[7px] w-[42px] rounded-full bg-surface-3/80 blur-[1px]" />
      <span className="h-[7px] w-[64px] rounded-full bg-surface-3/60 blur-[1px]" />
      <span className="h-[7px] w-[28px] rounded-full bg-surface-3/70 blur-[1px]" />
    </span>
  );
}

function useCardCopy(value: string) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    void copyPlain(value).then((ok) => {
      if (ok) {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1600);
      }
    });
  };
  return { copied, copy };
}

/** Kartu secret blok (fenced ```secret). */
export function SecretContentCard({ value, complete }: { value: string; complete: boolean }) {
  const gate = useSecretReveal(value);
  const { copied, copy } = useCardCopy(value);

  // Streaming: marker pembuka terlihat tapi nilai belum lengkap.
  if (!complete) {
    return (
      <div
        role="status"
        className="flex h-11 w-full items-center gap-2.5 rounded-[10px] border border-border bg-code-bg px-3"
      >
        <Lock className="size-4 shrink-0 text-text-tertiary" aria-hidden />
        <span className="min-w-0 flex-1 truncate text-xs text-text-tertiary">
          Menerima informasi sensitif
          <span aria-hidden className="ml-1.5 inline-flex items-baseline gap-0.5">
            <span className="size-1 rounded-full bg-text-tertiary motion-safe:animate-pulse" />
            <span className="size-1 rounded-full bg-text-tertiary motion-safe:animate-pulse [animation-delay:150ms]" />
            <span className="size-1 rounded-full bg-text-tertiary motion-safe:animate-pulse [animation-delay:300ms]" />
          </span>
        </span>
      </div>
    );
  }

  if (!gate.revealed) {
    return (
      <>
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            gate.openDialog();
          }}
          aria-label="Informasi sensitif — ketuk untuk buka"
          className="flex h-11 w-full items-center gap-2.5 rounded-[10px] border border-border bg-code-bg px-3 text-left transition-colors hover:border-border-strong"
        >
          <Lock className="size-4 shrink-0 text-text-tertiary" aria-hidden />
          <span className="flex min-w-0 flex-1 flex-col gap-1.5">
            <MaskBars />
            <span className="truncate text-[11px] leading-none text-text-tertiary">
              Informasi sensitif — ketuk untuk buka
            </span>
          </span>
          <Eye className="size-4 shrink-0 text-text-tertiary" aria-hidden />
        </button>
        <SecretUnlockDialog open={gate.dialogOpen} onOpenChange={gate.closeDialog} onUnlocked={gate.unlock} />
      </>
    );
  }

  return (
    <div className="w-full overflow-hidden rounded-[10px] border border-border bg-code-bg">
      <div className="flex h-9 items-center justify-between gap-1 border-b border-border pr-1.5 pl-3">
        <span className="flex min-w-0 items-center gap-2">
          <LockOpen className="size-3.5 shrink-0 text-text-tertiary" aria-hidden />
          <span className="text-[11px] font-semibold tracking-wide text-text-tertiary uppercase">
            Informasi sensitif
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-1">
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="Salin nilai"
            onClick={copy}
            className="text-text-tertiary hover:text-text-primary"
          >
            {copied ? <Check className="text-status-connected" aria-hidden /> : <Copy aria-hidden />}
          </Button>
          <Button
            variant="ghost"
            size="xs"
            onClick={gate.lock}
            className="h-[26px] gap-1.5 rounded-md px-2 text-xs text-text-secondary hover:text-text-primary"
          >
            <Lock className="size-3.5" aria-hidden />
            Kunci
          </Button>
        </span>
      </div>
      <pre
        onClick={(event) => {
          if (tapCopyBlocked(event.target)) return;
          copy();
        }}
        className="cursor-pointer overflow-x-auto p-3 font-mono text-[13px] leading-5 break-all whitespace-pre-wrap text-code-default"
      >
        {value}
      </pre>
    </div>
  );
}

/** Chip secret inline (`%%nilai%%`) di dalam paragraf. */
export function SecretInlineChip({ value, complete }: { value: string; complete: boolean }) {
  const gate = useSecretReveal(value);
  const { copied, copy } = useCardCopy(value);

  if (!complete) {
    return (
      <span className="inline-flex items-center gap-1 rounded-[6px] border border-border bg-code-inline-bg px-[6px] py-[2px] align-baseline font-mono text-[13px] leading-[inherit] text-text-tertiary">
        <Lock className="size-3 shrink-0" aria-hidden />
        <span className="motion-safe:animate-pulse">menerima…</span>
      </span>
    );
  }

  if (!gate.revealed) {
    return (
      <>
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            gate.openDialog();
          }}
          aria-label="Informasi sensitif — ketuk untuk buka"
          className="inline-flex items-center gap-1 rounded-[6px] border border-border bg-code-inline-bg px-[6px] py-[2px] align-baseline font-mono text-[13px] leading-[inherit] text-code-fn transition-colors hover:border-border-strong"
        >
          <Lock className="size-3 shrink-0 text-text-tertiary" aria-hidden />
          <span aria-hidden className="tracking-[2px]">
            ••••••
          </span>
        </button>
        <SecretUnlockDialog open={gate.dialogOpen} onOpenChange={gate.closeDialog} onUnlocked={gate.unlock} />
      </>
    );
  }

  return (
    <span className="inline-flex max-w-full items-center gap-1 rounded-[6px] border border-status-connected/40 bg-code-inline-bg px-[6px] py-[2px] align-baseline font-mono text-[13px] leading-[inherit]">
      <button
        type="button"
        onClick={(event) => {
          // Fragment wins: never let the enclosing li/td tap-copy also run.
          event.stopPropagation();
          copy();
        }}
        aria-label="Salin nilai"
        className="min-w-0 max-w-[16rem] truncate text-code-default"
      >
        {copied ? <Check className="size-3 text-status-connected" aria-hidden /> : value}
      </button>
      <button
        type="button"
        onClick={(event) => {
          event.stopPropagation();
          gate.lock();
        }}
        aria-label="Kunci kembali"
        className="shrink-0 text-text-tertiary hover:text-text-primary"
      >
        <Lock className="size-3" aria-hidden />
      </button>
    </span>
  );
}
