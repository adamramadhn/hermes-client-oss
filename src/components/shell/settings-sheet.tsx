"use client";

import { useEffect, useState } from "react";
import {
  AudioLines,
  Bell,
  BellOff,
  Check,
  Download,
  Grid2x2,
  Info,
  KeyRound,
  Layout,
  Loader2,
  Server,
  ShieldCheck,
  ShieldOff,
  X,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { sendTestNotification } from "@/lib/gateway/client";
import {
  authCooldownRemaining,
  changeSecretPass,
  hasPass,
  PASS_MIN_LENGTH,
  removeSecretPass,
  SECRET_PASS_CHANGED_EVENT,
  setSecretPass,
} from "@/lib/secret-pass";
import {
  disablePush,
  enablePush,
  getPushSubscription,
  pushSupported,
  writePushPref,
} from "@/lib/push/subscribe";
import {
  PRIVACY_MODEL_LABEL,
  usePrivacySettings,
  type PrivacyModel,
} from "@/lib/voice/privacy";
import { setPixelTheme, usePixelTheme } from "@/components/theme/pixel-theme";
import { setColorMode, useColorMode } from "@/components/theme/color-mode";
import type { ColorModePref } from "@/lib/theme/color-mode";
import { cn } from "cn";
import {
  VOICE_STYLE_EVENT,
  getVoiceStyle,
  setVoiceStyle,
  type VoiceStyle,
} from "@/lib/voice/voice-style";

type PushState = "loading" | "unsupported" | "off" | "on" | "busy";

interface SettingsSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  connected: boolean;
}

/**
 * Mobile settings sheet: what actually exists in this app — notifications,
 * install, layout, and connection info. No dead toggles.
 */
/**
 * Tema piksel: the On/Off state of a switch row becomes a stepped-corner
 * "thumb" chip (shape from [data-pixel="button"]). These utilities only
 * match under html[data-theme="pixel"] — theme OFF renders plain text as before.
 */
const PIXEL_CHIP = "in-data-[theme=pixel]:px-2 in-data-[theme=pixel]:py-0.5 in-data-[theme=pixel]:bg-surface-3";
const PIXEL_CHIP_ON = "in-data-[theme=pixel]:px-2 in-data-[theme=pixel]:py-0.5 in-data-[theme=pixel]:bg-accent-muted";

export function SettingsSheet({ open, onOpenChange, connected }: SettingsSheetProps) {
  const [push, setPush] = useState<PushState>("loading");
  const [installed, setInstalled] = useState(false);
  const [installPrompt, setInstallPrompt] = useState<
    (Event & { prompt: () => Promise<void> }) | null
  >(null);
  const [testing, setTesting] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [voiceStyle, setVoiceStyleState] = useState<VoiceStyle>("rangkuman");

  useEffect(() => {
    const sync = () => setVoiceStyleState(getVoiceStyle());
    sync();
    window.addEventListener(VOICE_STYLE_EVENT, sync);
    return () => window.removeEventListener(VOICE_STYLE_EVENT, sync);
  }, []);
  const { stored, paused, set: setPrivacy } = usePrivacySettings();

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void (async () => {
      const standalone = window.matchMedia("(display-mode: standalone)").matches;
      setInstalled(standalone);
      if (!pushSupported()) {
        setPush("unsupported");
        return;
      }
      const sub = await getPushSubscription();
      if (!cancelled) setPush(sub && Notification.permission === "granted" ? "on" : "off");
    })();
    return () => {
      cancelled = true;
    };
  }, [open]);

  useEffect(() => {
    const onPrompt = (event: Event) => {
      event.preventDefault();
      setInstallPrompt(event as Event & { prompt: () => Promise<void> });
    };
    window.addEventListener("beforeinstallprompt", onPrompt);
    return () => window.removeEventListener("beforeinstallprompt", onPrompt);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 2200);
    return () => clearTimeout(timer);
  }, [toast]);

  async function togglePush() {
    if (push === "busy" || push === "unsupported") return;
    setPush("busy");
    try {
      if (push === "on") {
        await disablePush(setToast); // persists pref "off"
        setPush("off");
        return;
      }
      const ok = await enablePush(setToast); // persists "blocked" on denial
      if (ok) {
        writePushPref("on");
        setPush("on");
      } else {
        setPush("off");
      }
    } catch {
      setPush("off");
      setToast("Could not update notifications");
    }
  }

  async function testNotification() {
    if (testing) return;
    setTesting(true);
    try {
      const result = await sendTestNotification();
      setToast(result.ok ? "Test notification sent" : "Gateway rejected the test");
    } finally {
      setTesting(false);
    }
  }

  const rowClass =
    "flex w-full items-center gap-3 rounded-[10px] px-3 py-3 text-left text-[15px] transition-colors";

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        showCloseButton={false}
        className="flex w-full max-w-none flex-col gap-0 border-border bg-surface-1 pt-[env(safe-area-inset-top)] data-[side=right]:w-full sm:max-w-[380px] data-[side=right]:sm:max-w-[380px]"
      >
        <SheetHeader className="border-b border-border py-2.5 pr-2 pl-4">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <SheetTitle data-pixel="title" className="truncate text-[15px] font-semibold text-text-primary">
                Settings
              </SheetTitle>
              <SheetDescription className="mt-0.5 text-[12px] text-text-tertiary">
                Personal Hermes client
              </SheetDescription>
            </div>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Close settings"
              onClick={() => onOpenChange(false)}
              className="shrink-0"
            >
              <X className="text-text-secondary" aria-hidden />
            </Button>
          </div>
        </SheetHeader>

        <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-4 pt-4 pb-[calc(env(safe-area-inset-bottom)+16px)]">
          {/* Connection */}
          <section data-pixel="frame" className="rounded-[12px] border border-border bg-surface-2/40">
            <div className="flex items-center gap-3 px-3 py-3">
              <Server className="size-4 shrink-0 text-text-tertiary" aria-hidden />
              <div className="min-w-0 flex-1">
                <p className="text-[14px] font-medium text-text-primary">Gateway</p>
                <p className="truncate text-[12px] text-text-tertiary">
                  {connected ? "gateway · default" : "Disconnected — showing cached data"}
                </p>
              </div>
              <span
                className={`flex items-center gap-1.5 text-[12px] ${
                  connected ? "text-status-connected" : "text-text-tertiary"
                }`}
              >
                <span
                  className={`size-1.5 rounded-full ${
                    connected ? "bg-status-connected" : "bg-text-tertiary"
                  }`}
                />
                {connected ? "Connected" : "Offline"}
              </span>
            </div>
          </section>

          {/* Notifications */}
          <section>
            <p data-pixel="label" className="mb-1.5 px-1 text-[11px] font-semibold uppercase tracking-wide text-text-tertiary">
              Notifications
            </p>
            <div data-pixel="frame" className="overflow-hidden rounded-[12px] border border-border bg-surface-2/40">
              <button
                type="button"
                onClick={() => void togglePush()}
                disabled={push === "loading" || push === "busy" || push === "unsupported"}
                className={`${rowClass} hover:bg-surface-3/40 disabled:opacity-60`}
              >
                {push === "on" ? (
                  <Bell className="size-4 shrink-0 text-accent-ink" aria-hidden />
                ) : (
                  <BellOff className="size-4 shrink-0 text-text-tertiary" aria-hidden />
                )}
                <span className="min-w-0 flex-1 text-text-primary">Push notifications</span>
                {push === "loading" || push === "busy" ? (
                  <Loader2 className="size-4 animate-spin text-text-tertiary" aria-hidden />
                ) : push === "unsupported" ? (
                  <span className="text-[12px] text-text-tertiary">Unsupported</span>
                ) : (
                  <span
                    data-pixel="button"
                    className={`flex items-center gap-1 text-[12px] ${
                      push === "on" ? `text-accent-ink ${PIXEL_CHIP_ON}` : `text-text-tertiary ${PIXEL_CHIP}`
                    }`}
                  >
                    {push === "on" && <Check className="size-3.5" aria-hidden />}
                    {push === "on" ? "On" : "Off"}
                  </span>
                )}
              </button>
              <div className="h-px bg-border" />
              <button
                type="button"
                onClick={() => void testNotification()}
                disabled={testing || push !== "on"}
                className={`${rowClass} hover:bg-surface-3/40 disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:[&>svg]:opacity-60`}
              >
                <Bell className="size-4 shrink-0 text-text-tertiary" aria-hidden />
                <span className="min-w-0 flex-1">
                  <span className="block text-text-primary">
                    {testing ? "Sending…" : "Send test notification"}
                  </span>
                  {push !== "on" && (
                    <span className="block text-[12px] text-text-tertiary">
                      Turn on push notifications first
                    </span>
                  )}
                </span>
              </button>
              <div className="h-px bg-border" />
              <button
                type="button"
                role="switch"
                aria-checked={voiceStyle === "rangkuman"}
                onClick={() => setVoiceStyle(voiceStyle === "rangkuman" ? "penuh" : "rangkuman")}
                className={`${rowClass} hover:bg-surface-3/40`}
              >
                <AudioLines className="size-4 shrink-0 text-text-tertiary" aria-hidden />
                <span className="min-w-0 flex-1">
                  <span className="block text-text-primary">
                    {voiceStyle === "rangkuman" ? "Suara: rangkuman" : "Suara: teks penuh"}
                  </span>
                  <span className="block text-[12px] text-text-tertiary">
                    {voiceStyle === "rangkuman"
                      ? "Balasan panjang diringkas jadi 1–2 kalimat"
                      : "Membacakan seluruh teks (tanpa kode, tabel, link)"}
                  </span>
                </span>
                <span data-pixel="button" className={`text-[12px] text-text-tertiary ${PIXEL_CHIP}`}>
                  Ganti
                </span>
              </button>
            </div>
          </section>

          {/* Privasi STT */}
          <section>
            <p data-pixel="label" className="mb-1.5 px-1 text-[11px] font-semibold uppercase tracking-wide text-text-tertiary">
              Privasi STT
            </p>
            <div data-pixel="frame" className="overflow-hidden rounded-[12px] border border-border bg-surface-2/40">
              <button
                type="button"
                onClick={() => setPrivacy({ mode: !stored.mode })}
                aria-pressed={stored.mode}
                className={`${rowClass} hover:bg-surface-3/40`}
              >
                {stored.mode ? (
                  <ShieldCheck className={cn("size-4 shrink-0", paused ? "text-status-approval" : "text-status-connected")} aria-hidden />
                ) : (
                  <ShieldOff className="size-4 shrink-0 text-text-tertiary" aria-hidden />
                )}
                <span className="min-w-0 flex-1">
                  <span className="block text-text-primary">Mode privat</span>
                  <span className="block text-[12px] text-text-tertiary">
                    {paused
                      ? "Dijeda selama hands-free — suara lewat Groq dulu"
                      : stored.mode
                        ? "Suara ditranskripsi lokal di VPS ini"
                        : "Suara lewat Groq (gateway) — cepat"}
                  </span>
                </span>
                <span
                  data-pixel="button"
                  className={`flex items-center gap-1 text-[12px] ${stored.mode && !paused ? PIXEL_CHIP_ON : PIXEL_CHIP} ${
                    paused
                      ? "text-status-approval"
                      : stored.mode
                        ? "text-status-connected"
                        : "text-text-tertiary"
                  }`}
                >
                  {stored.mode && !paused && <Check className="size-3.5" aria-hidden />}
                  {paused ? "Dijeda" : stored.mode ? "On" : "Off"}
                </span>
              </button>
              {stored.mode && (
                <>
                  <div className="h-px bg-border" />
                  <div className="px-3 py-3">
                    <p className="mb-2 text-[12px] text-text-tertiary">Model whisper lokal</p>
                    <div
                      role="radiogroup"
                      aria-label="Model whisper lokal"
                      className="grid grid-cols-2 gap-1 rounded-[10px] border border-border bg-surface-3/40 p-1"
                    >
                      {(Object.keys(PRIVACY_MODEL_LABEL) as PrivacyModel[]).map((model) => {
                        const selected = stored.model === model;
                        return (
                          <button
                            key={model}
                            type="button"
                            role="radio"
                            aria-checked={selected}
                            onClick={() => setPrivacy({ model })}
                            className={`flex h-9 items-center justify-center rounded-[8px] px-2 text-[12px] font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50 ${
                              selected
                                ? "bg-surface-1 text-text-primary shadow-sm"
                                : "text-text-secondary hover:bg-surface-2"
                            }`}
                          >
                            {PRIVACY_MODEL_LABEL[model]}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </>
              )}
              <div className="h-px bg-border" />
              <div className={`${rowClass} cursor-default`}>
                <Info className="size-4 shrink-0 text-text-tertiary" aria-hidden />
                <p className="min-w-0 flex-1 text-[12px] leading-4 text-text-tertiary">
                  Audio lokal tidak keluar VPS · latensi ±22-40 detik per ucapan
                </p>
              </div>
            </div>
          </section>

          {/* Info sensitif (password tampilan) */}
          <SecretPassSection onToast={setToast} />

          {/* Tampilan — Tema piksel (one <html> attribute; see lib/theme) */}
          <PixelThemeSection rowClass={rowClass} />

          {/* App */}
          <section>
            <p data-pixel="label" className="mb-1.5 px-1 text-[11px] font-semibold uppercase tracking-wide text-text-tertiary">
              App
            </p>
            <div data-pixel="frame" className="overflow-hidden rounded-[12px] border border-border bg-surface-2/40">
              <button
                type="button"
                disabled={installed || !installPrompt}
                onClick={() => {
                  void installPrompt?.prompt();
                  setInstallPrompt(null);
                }}
                className={`${rowClass} hover:bg-surface-3/40 disabled:cursor-default disabled:hover:bg-transparent disabled:[&>svg]:opacity-60`}
              >
                <Download className="size-4 shrink-0 text-text-tertiary" aria-hidden />
                <span className="min-w-0 flex-1 text-text-primary">Install app</span>
                <span className="text-[12px] text-text-tertiary">
                  {installed ? "Installed" : installPrompt ? "Available" : "Use browser menu"}
                </span>
              </button>
              {/* Desktop-only: the rails and [ / ] shortcuts don't exist on mobile. */}
              <div className="hidden h-px bg-border lg:block" />
              <div className={`${rowClass} hidden cursor-default lg:flex`}>
                <Layout className="size-4 shrink-0 text-text-tertiary" aria-hidden />
                <div className="min-w-0 flex-1">
                  <p className="text-text-primary">Layout</p>
                  <p className="text-[12px] text-text-tertiary">
                    Sidebars persist per device ( [ / ] )
                  </p>
                </div>
              </div>
              <div className="h-px bg-border" />
              <div className={`${rowClass} cursor-default`}>
                <Info className="size-4 shrink-0 text-text-tertiary" aria-hidden />
                <div className="min-w-0 flex-1">
                  <p className="text-text-primary">About</p>
                  <p className="text-[12px] text-text-tertiary">
                    Hermes Client PWA · personal use
                  </p>
                </div>
              </div>
            </div>
          </section>
        </div>

        {toast && (
          <div className="pointer-events-none absolute inset-x-4 bottom-[calc(env(safe-area-inset-bottom)+16px)] rounded-[10px] bg-surface-3 px-3 py-2 text-center text-[13px] text-text-primary shadow-lg">
            {toast}
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}

/* ------------------------------------------------------------------ */
/* Info sensitif — password gate for masked assistant content         */
/* ------------------------------------------------------------------ */

type PassFlow = "idle" | "set" | "change" | "remove";

function wrongPassMessage(): string {
  return authCooldownRemaining() > 0
    ? "Terlalu banyak percobaan salah — tunggu sebentar (30 detik)."
    : "Kata sandi salah.";
}

function SecretPassSection({ onToast }: { onToast: (message: string) => void }) {
  const [flow, setFlow] = useState<PassFlow>("idle");
  const [hasPassword, setHasPassword] = useState(false);
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const resetFlow = () => {
    setFlow("idle");
    setCurrent("");
    setNext("");
    setError(null);
  };

  useEffect(() => {
    const sync = () => {
      setHasPassword(hasPass());
      resetFlow();
    };
    sync();
    window.addEventListener(SECRET_PASS_CHANGED_EVENT, sync);
    return () => window.removeEventListener(SECRET_PASS_CHANGED_EVENT, sync);
  }, []);

  const submit = async () => {
    if (busy) return;
    setError(null);

    if (flow === "remove") {
      if (!current) {
        setError("Masukkan kata sandi lama.");
        return;
      }
      setBusy(true);
      const ok = await removeSecretPass(current);
      setBusy(false);
      if (!ok) {
        setError(wrongPassMessage());
        return;
      }
      onToast("Kata sandi info sensitif dihapus");
      setHasPassword(false);
      resetFlow();
      return;
    }

    // flow === "set" | "change"
    if (flow === "change" && !current) {
      setError("Masukkan kata sandi lama.");
      return;
    }
    if (next.length < PASS_MIN_LENGTH) {
      setError(`Kata sandi minimal ${PASS_MIN_LENGTH} karakter.`);
      return;
    }
    setBusy(true);
    const result = flow === "change" ? await changeSecretPass(current, next) : await setSecretPass(next);
    setBusy(false);
    if (!result.ok) {
      if (result.reason === "wrong-old") setError(wrongPassMessage());
      else if (result.reason === "too-short") setError(`Kata sandi minimal ${PASS_MIN_LENGTH} karakter.`);
      else setError("Gagal menyimpan — coba lagi.");
      return;
    }
    setHasPassword(true);
    onToast(flow === "change" ? "Kata sandi info sensitif diganti" : "Kata sandi info sensitif terpasang");
    resetFlow();
  };

  const inputClass =
    "h-10 w-full rounded-[10px] border border-border bg-surface-1 px-3 text-[14px] text-text-primary outline-none placeholder:text-text-tertiary focus-visible:ring-2 focus-visible:ring-ring/50";
  const actionButton =
    "h-9 rounded-[8px] px-3 text-[12px] font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50";

  return (
    <section>
      <p data-pixel="label" className="mb-1.5 px-1 text-[11px] font-semibold uppercase tracking-wide text-text-tertiary">
        Info sensitif
      </p>
      <div data-pixel="frame" className="overflow-hidden rounded-[12px] border border-border bg-surface-2/40">
        <div className="flex w-full items-center gap-3 px-3 py-3">
          <KeyRound className="size-4 shrink-0 text-text-tertiary" aria-hidden />
          <span className="min-w-0 flex-1">
            <span className="block text-text-primary">
              {hasPassword ? "Kata sandi terpasang" : "Belum ada kata sandi"}
            </span>
            <span className="block text-[12px] text-text-tertiary">
              {hasPassword
                ? "Info sensitif terkunci — butuh kata sandi untuk lihat/copy"
                : "Atur kata sandi untuk mengunci info sensitif di chat"}
            </span>
          </span>
        </div>

        <div className="h-px bg-border" />

        {flow === "idle" ? (
          <div className="flex items-center gap-2 px-3 py-2.5">
            <button
              type="button"
              onClick={() => (hasPassword ? setFlow("change") : setFlow("set"))}
              className={`${actionButton} bg-surface-3 text-text-primary hover:bg-surface-3/60`}
            >
              {hasPassword ? "Ganti kata sandi" : "Atur kata sandi"}
            </button>
            {hasPassword && (
              <button
                type="button"
                onClick={() => setFlow("remove")}
                className={`${actionButton} text-status-error hover:bg-surface-3/40`}
              >
                Hapus
              </button>
            )}
          </div>
        ) : (
          <div className="flex flex-col gap-2 px-3 py-3">
            {(flow === "change" || flow === "remove") && (
              <input
                type="password"
                value={current}
                onChange={(event) => setCurrent(event.target.value)}
                placeholder="Kata sandi lama"
                autoComplete="off"
                className={inputClass}
              />
            )}
            {(flow === "set" || flow === "change") && (
              <input
                type="password"
                value={next}
                onChange={(event) => setNext(event.target.value)}
                placeholder="Kata sandi baru"
                autoComplete="off"
                className={inputClass}
              />
            )}
            {error && (
              <p role="alert" className="text-[12px] text-status-error">
                {error}
              </p>
            )}
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => void submit()}
                className={`${actionButton} bg-accent-brand text-white hover:opacity-90 disabled:opacity-50`}
              >
                {busy ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : "Simpan"}
              </button>
              <button
                type="button"
                onClick={resetFlow}
                className={`${actionButton} text-text-secondary hover:bg-surface-3/40`}
              >
                Batal
              </button>
            </div>
          </div>
        )}

        <div className="h-px bg-border" />

        <div className="flex items-center gap-3 px-3 py-2.5">
          <Info className="size-4 shrink-0 text-text-tertiary" aria-hidden />
          <p className="min-w-0 flex-1 text-[12px] leading-4 text-text-tertiary">
            Kunci tampilan di perangkat ini — bukan enkripsi; teks tetap tersimpan di transcript gateway.
          </p>
        </div>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Tampilan — Mode tampilan + Tema piksel                              */
/* ------------------------------------------------------------------ */

const COLOR_MODE_OPTIONS: { value: ColorModePref; label: string }[] = [
  { value: "light", label: "Terang" },
  { value: "dark", label: "Gelap" },
  { value: "system", label: "Sistem" },
];

function PixelThemeSection({ rowClass }: { rowClass: string }) {
  const on = usePixelTheme();
  const mode = useColorMode();
  return (
    <section>
      <p data-pixel="label" className="mb-1.5 px-1 text-[11px] font-semibold uppercase tracking-wide text-text-tertiary">
        Tampilan
      </p>
      <div data-pixel="frame" className="overflow-hidden rounded-[12px] border border-border bg-surface-2/40">
        <div className="px-3 py-3">
          <p id="color-mode-label" className="mb-2 text-[12px] text-text-tertiary">
            Mode tampilan
          </p>
          <div
            role="radiogroup"
            aria-labelledby="color-mode-label"
            data-pixel="square"
            className="grid grid-cols-3 gap-1 rounded-[10px] border border-border bg-surface-3/40 p-1"
          >
            {COLOR_MODE_OPTIONS.map(({ value, label }) => {
              const selected = mode === value;
              return (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  data-pixel="square"
                  onClick={() => setColorMode(value)}
                  className={`flex h-9 items-center justify-center rounded-[8px] px-2 text-[12px] font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50 ${
                    selected
                      ? "bg-surface-1 text-text-primary shadow-sm"
                      : "text-text-secondary hover:bg-surface-2"
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </div>
        <div className="h-px bg-border" />
        <button
          type="button"
          role="switch"
          aria-checked={on}
          onClick={() => setPixelTheme(!on)}
          className={`${rowClass} hover:bg-surface-3/40`}
        >
          <Grid2x2 className={cn("size-4 shrink-0", on ? "text-accent-ink" : "text-text-tertiary")} aria-hidden />
          <span className="min-w-0 flex-1">
            <span className="block text-text-primary">Tema piksel</span>
            <span className="block text-[12px] text-text-tertiary">
              Bingkai, ikon, dan judul bergaya piksel. Isi chat dan input tetap huruf biasa.
            </span>
          </span>
          <span
            data-pixel="button"
            className={`flex items-center gap-1 text-[12px] ${
              on ? `text-accent-ink ${PIXEL_CHIP_ON}` : `text-text-tertiary ${PIXEL_CHIP}`
            }`}
          >
            {on && <Check className="size-3.5" aria-hidden />}
            {on ? "On" : "Off"}
          </span>
        </button>
      </div>
    </section>
  );
}
