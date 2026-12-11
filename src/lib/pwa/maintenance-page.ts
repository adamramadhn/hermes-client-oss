/**
 * Self-contained maintenance page (served at /maintenance and, by the service
 * worker, IN PLACE of any 5xx navigation — e.g. Cloudflare's 502 while the
 * origin is down). One HTML string: inline CSS, inline SVG mascot, inline
 * script. No Next chunks, fonts, images or API calls, so it renders even when
 * every other asset is unreachable.
 */
import { DEFAULT_PALETTES } from "@/lib/mascot/data";
import { frameFor, gridRuns, letterMap, type Grid } from "@/lib/mascot/engine";

export const MAINTENANCE_PATH = "/maintenance";
/** Auto-retry cadence (seconds). */
export const MAINTENANCE_RETRY_S = 25;

/**
 * Return-path sanitizer, kept as SOURCE so the inline page script and the unit
 * tests run the exact same code. Same-origin absolute paths only (no "//host",
 * no backslash tricks, no scheme), never the maintenance page itself.
 */
export const SAFE_RETURN_PATH_SRC = `function safeReturnPath(raw) {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 2048) return "/";
  if (raw.charAt(0) !== "/" || raw.charAt(1) === "/" || raw.charAt(1) === "\\\\") return "/";
  if (/[\\u0000-\\u001f\\\\]/.test(raw)) return "/";
  var path = raw.split(/[?#]/)[0];
  if (path === "${MAINTENANCE_PATH}" || path.indexOf("${MAINTENANCE_PATH}/") === 0) return "/";
  return raw;
}`;

function svgFrame(g: Grid, lmap: Record<string, string>): string {
  return gridRuns(g.map((row) => row.join("")))
    .map((r) => `<rect x="${r.x}" y="${r.y}" width="${r.w}" height="1" fill="${lmap[r.c] ?? "#f00"}"/>`)
    .join("");
}

/** Sleeping tabby, two frames (small z / big Z) swapped by CSS. */
function mascotSvg(): string {
  const lmap = letterMap(DEFAULT_PALETTES.tabi);
  const a = svgFrame(frameFor("tidur", 0), lmap);
  const b = svgFrame(frameFor("tidur", 2), lmap);
  return (
    `<svg class="cat" viewBox="0 0 20 20" width="160" height="160" shape-rendering="crispEdges" aria-hidden="true">` +
    `<g class="fa">${a}</g><g class="fb">${b}</g></svg>`
  );
}

const CSS = `
:root{color-scheme:dark}
*{box-sizing:border-box}
html,body{margin:0;height:100%}
body{min-height:100vh;min-height:100dvh;display:flex;align-items:center;justify-content:center;
background:#0a0a0b;color:#f4f4f5;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;
padding:max(16px,env(safe-area-inset-top)) 16px max(16px,env(safe-area-inset-bottom))}
main{width:100%;max-width:360px;text-align:center}
.cat{display:block;margin:0 auto 12px;width:160px;height:160px;image-rendering:pixelated}
.fb{visibility:hidden}
@keyframes zz{0%,49.9%{visibility:visible}50%,100%{visibility:hidden}}
.fa{animation:zz 1.2s steps(1) infinite}
.fb{animation:zz 1.2s steps(1) infinite reverse}
.floor{height:6px;width:132px;margin:-14px auto 24px;
background:repeating-conic-gradient(#1c1c20 0 25%,transparent 0 50%) 0 0/12px 12px}
h1{font-size:1.125rem;line-height:1.4;margin:0 0 8px;letter-spacing:.02em;text-shadow:2px 2px 0 rgb(0 0 0/.5)}
p{font-size:.9rem;line-height:1.55;color:#a1a1aa;margin:0 0 20px}
.btn{display:inline-flex;align-items:center;justify-content:center;min-height:44px;min-width:160px;
padding:0 20px;border:0;background:#ff7a1a;color:#1a0d03;font-family:inherit;font-size:.95rem;font-weight:600;line-height:1;text-decoration:none;
cursor:pointer;-webkit-tap-highlight-color:transparent;
clip-path:polygon(0 8px,4px 8px,4px 4px,8px 4px,8px 0,calc(100% - 8px) 0,calc(100% - 8px) 4px,calc(100% - 4px) 4px,calc(100% - 4px) 8px,100% 8px,100% calc(100% - 8px),calc(100% - 4px) calc(100% - 8px),calc(100% - 4px) calc(100% - 4px),calc(100% - 8px) calc(100% - 4px),calc(100% - 8px) 100%,8px 100%,8px calc(100% - 4px),4px calc(100% - 4px),4px calc(100% - 8px),0 calc(100% - 8px))}
.btn:hover{background:#ff9142}
.btn:focus-visible{outline:none;box-shadow:inset 0 0 0 2px #1a0d03,inset 0 0 0 4px #f4f4f5}
.btn[aria-busy=true]{opacity:.7;cursor:progress}
.meta{margin-top:14px;font-size:.8rem;color:#a1a1aa;font-variant-numeric:tabular-nums;min-height:1.2em}
@media (prefers-reduced-motion:reduce){.fa,.fb{animation:none}.fb{visibility:hidden}}
`;

const SCRIPT = `(function(){
${SAFE_RETURN_PATH_SRC}
var RETRY = ${MAINTENANCE_RETRY_S};
var here = location.pathname;
var target = here === "${MAINTENANCE_PATH}"
  ? safeReturnPath(new URLSearchParams(location.search).get("from") || "/")
  : location.pathname + location.search + location.hash;
var btn = document.getElementById("retry");
var meta = document.getElementById("meta");
var status = document.getElementById("status");
var title = document.getElementById("title");
var lead = document.getElementById("lead");
btn.setAttribute("href", target);
function setOffline(){
  var off = navigator.onLine === false;
  title.textContent = off ? "Anda sedang luring" : "Server sedang bermasalah";
  lead.textContent = off
    ? "Perangkat tidak tersambung ke internet. Hermes akan mencoba lagi begitu sambungan kembali."
    : "Hermes tidak bisa dijangkau sebentar. Halaman ini akan mencoba sendiri dan membawa Anda kembali begitu server pulih.";
}
function go(){
  if (target === location.pathname + location.search + location.hash) location.reload();
  else location.replace(target);
}
var left = RETRY, busy = false;
function tick(){
  if (busy || document.hidden) return;
  left -= 1;
  if (left <= 0) { attempt(); return; }
  meta.textContent = "Mencoba lagi dalam " + left + " dtk";
}
function attempt(){
  if (busy) return;
  busy = true;
  btn.setAttribute("aria-busy", "true");
  meta.textContent = "Menghubungi server\\u2026";
  fetch(target, { cache: "no-store", redirect: "manual", credentials: "same-origin" })
    .then(function(r){ return r.type === "opaqueredirect" || (r.status > 0 && r.status < 500); })
    .catch(function(){ return false; })
    .then(function(ok){
      if (ok) { meta.textContent = "Server pulih, memuat ulang\\u2026"; go(); return; }
      busy = false;
      btn.removeAttribute("aria-busy");
      setOffline();
      status.textContent = "Masih belum bisa dijangkau.";
      left = RETRY;
      meta.textContent = "Mencoba lagi dalam " + left + " dtk";
    });
}
btn.addEventListener("click", function(e){ e.preventDefault(); attempt(); });
document.addEventListener("visibilitychange", function(){ if (!document.hidden) attempt(); });
window.addEventListener("online", function(){ setOffline(); attempt(); });
window.addEventListener("offline", setOffline);
setOffline();
meta.textContent = "Mencoba lagi dalam " + left + " dtk";
setInterval(tick, 1000);
})();`;

/** Full HTML document for the maintenance page (pure; computed once per process). */
export function renderMaintenanceHtml(): string {
  return (
    `<!doctype html><html lang="id"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">` +
    `<meta name="theme-color" content="#0A0A0B"><meta name="robots" content="noindex">` +
    `<title>Hermes — server bermasalah</title><style>${CSS}</style></head><body><main>` +
    mascotSvg() +
    `<div class="floor" aria-hidden="true"></div>` +
    `<h1 id="title">Server sedang bermasalah</h1>` +
    `<p id="lead">Hermes tidak bisa dijangkau sebentar. Halaman ini akan mencoba sendiri dan membawa Anda kembali begitu server pulih.</p>` +
    `<a id="retry" class="btn" href="/">Coba lagi</a>` +
    `<div id="meta" class="meta" aria-hidden="true"></div>` +
    `<div id="status" class="meta" role="status" aria-live="polite"></div>` +
    `</main><script>${SCRIPT}</script></body></html>`
  );
}
