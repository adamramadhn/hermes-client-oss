"use client";

import { useEffect, useState } from "react";

import { AUTH_EXPIRED_EVENT, PESAN_SESI_HABIS } from "@/lib/auth/sesi-akses";

/** Navigasi penuh ke akar: edge Access mengalihkan ke halaman login, lalu kembali ke "/". */
export function muatUlangUntukLogin(loc: Pick<Location, "assign"> = window.location): void {
  loc.assign("/");
}

/**
 * Full-screen notice when the Cloudflare Access session has expired (fetch
 * redirected to the Access login, threw because that redirect fails CORS, or
 * got 401 `kind: "access"` from the app middleware; see lib/auth/sesi-akses).
 * Without it the app showed "gateway unreachable", which looks like an outage.
 * The button is a FULL navigation to "/" (not an in-place reload of the current
 * view): the service worker passes navigations through, the edge answers with
 * the Access login, and after sign-in the user lands back on the app.
 */
export function AuthExpiryOverlay() {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener(AUTH_EXPIRED_EVENT, show);
    return () => window.removeEventListener(AUTH_EXPIRED_EVENT, show);
  }, []);

  if (!open) return null;

  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-label="Sesi login habis"
      className="fixed inset-0 z-[100] flex items-center justify-center bg-canvas/95 px-6 backdrop-blur-sm"
    >
      <div className="w-full max-w-sm rounded-[16px] border border-border-strong bg-surface-1 p-6 text-center shadow-2xl">
        <span
          aria-hidden
          className="mx-auto mb-4 flex size-10 items-center justify-center rounded-[12px] bg-status-approval/10 text-status-approval"
        >
          <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M21 12a9 9 0 1 1-9-9" strokeLinecap="round" />
            <path d="M12 7v5l3 2" strokeLinecap="round" />
          </svg>
        </span>
        <h1 className="text-[15px] font-semibold text-text-primary">{PESAN_SESI_HABIS}</h1>
        <p className="mt-2 text-[13px] leading-5 text-text-secondary">
          Bukan gangguan server: login Cloudflare Access sudah kedaluwarsa. Muat ulang untuk masuk lagi.
        </p>
        <button
          type="button"
          onClick={() => muatUlangUntukLogin()}
          className="mt-5 h-10 w-full rounded-[10px] bg-primary text-[13px] font-semibold text-on-accent hover:bg-accent-hover"
        >
          Muat ulang
        </button>
      </div>
    </div>
  );
}
