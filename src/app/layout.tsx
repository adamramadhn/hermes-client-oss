import type { Metadata, Viewport } from "next";
import { Inter, JetBrains_Mono } from "next/font/google";
import "./globals.css";

import { INSTALL_CAPTURE_SCRIPT } from "@/components/pwa/install-capture";
import { RegisterSW } from "@/components/pwa/register-sw";
import { AutoPush } from "@/components/pwa/auto-push";
import { AuthExpiryOverlay } from "@/components/pwa/auth-expiry-overlay";
import { ColorModeSync } from "@/components/theme/color-mode";
import { PixelThemeSync } from "@/components/theme/pixel-theme";
import { COLOR_MODE_SCRIPT, THEME_COLOR } from "@/lib/theme/color-mode";
import { PIXEL_THEME_SCRIPT } from "@/lib/theme/pixel-theme";
import { TooltipProvider } from "@/components/ui/tooltip";

const inter = Inter({
  variable: "--font-inter",
  subsets: ["latin"],
  display: "swap",
});

const jetbrainsMono = JetBrains_Mono({
  variable: "--font-jetbrains-mono",
  subsets: ["latin"],
  display: "swap",
});

export const metadata: Metadata = {
  title: {
    default: "Hermes Client",
    template: "%s · Hermes",
  },
  description: "Personal chat client for a self-hosted AI agent.",
  applicationName: "Hermes",
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "Hermes",
  },
  // Versioned filenames: /icons/* is cached `immutable`, so a changed mark
  // ships under a new name (see scripts/generate-icons.mjs → ICON_VERSION).
  icons: {
    icon: [
      { url: "/favicon.ico", sizes: "16x16 32x32 48x48" },
      { url: "/icons/icon-v2-16.png", sizes: "16x16", type: "image/png" },
      { url: "/icons/icon-v2-32.png", sizes: "32x32", type: "image/png" },
      { url: "/icons/icon-v2-48.png", sizes: "48x48", type: "image/png" },
      { url: "/icons/icon-v2-192.png", sizes: "192x192", type: "image/png" },
      { url: "/icons/icon-v2-512.png", sizes: "512x512", type: "image/png" },
    ],
    shortcut: [{ url: "/icons/favicon-v2-32.png", sizes: "32x32", type: "image/png" }],
    apple: [
      { url: "/icons/apple-touch-icon-v2.png", sizes: "180x180", type: "image/png" },
    ],
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  // Default (Gelap); the head script / ColorModeSync retint it for Terang.
  themeColor: THEME_COLOR.dark,
  // Both supported, dark preferred: the html element's own color-scheme
  // (globals.css, per data-mode) decides form controls + scrollbars.
  colorScheme: "dark light",
  viewportFit: "cover",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={`dark ${inter.variable} ${jetbrainsMono.variable}`}
      suppressHydrationWarning
    >
      <head>
        {/*
          Rendered by hand (not metadata.manifest): the site sits behind
          Cloudflare Access, and browsers fetch manifests WITHOUT cookies unless
          crossorigin="use-credentials" — otherwise the manifest request gets a
          302 to the Access login and the app is never installable.
        */}
        <link rel="manifest" href="/manifest.webmanifest" crossOrigin="use-credentials" />
        {/* Capture beforeinstallprompt before hydration (it fires ~once per document). */}
        <script dangerouslySetInnerHTML={{ __html: INSTALL_CAPTURE_SCRIPT }} />
        {/* Mode tampilan: Terang/Sistem applied before first paint (no dark flash). */}
        <script dangerouslySetInnerHTML={{ __html: COLOR_MODE_SCRIPT }} />
        {/* Tema piksel: set html[data-theme] before first paint (no flash). */}
        <script dangerouslySetInnerHTML={{ __html: PIXEL_THEME_SCRIPT }} />
      </head>
      <body className="bg-canvas font-sans text-text-primary antialiased">
        <TooltipProvider delayDuration={200}>{children}</TooltipProvider>
        <RegisterSW />
        <AutoPush />
        <AuthExpiryOverlay />
        <ColorModeSync />
        <PixelThemeSync />
      </body>
    </html>
  );
}
