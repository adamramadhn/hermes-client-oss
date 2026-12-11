import { renderMaintenanceHtml } from "@/lib/pwa/maintenance-page";

/**
 * GET /maintenance — standalone HTML (no root layout, no chunks). Precached by
 * public/sw.js and served in place of 5xx navigations while the origin is down.
 * A route handler instead of a page on purpose: a page would pull the root
 * layout's CSS/JS chunks, which are exactly what can't load in that state.
 */
const HTML = renderMaintenanceHtml();

export function GET() {
  return new Response(HTML, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      // Revalidate every time: the SW re-caches on install, and Cloudflare must
      // not pin an old copy at the edge.
      "Cache-Control": "no-cache",
      "X-Robots-Tag": "noindex",
    },
  });
}
