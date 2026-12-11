/**
 * Hermes app icon — vector source + PNG renders.
 *
 * Mark: Lucide "feather" glyph (ISC, lucide.dev) stroked in the canvas colour
 * on the brand-orange tile (#FF7A1A = --accent-brand). Writes:
 *   public/icons/logo.svg           rounded tile, transparent corners (source of truth)
 *   public/icons/logo-maskable.svg  full-bleed tile, glyph inside the 80% safe zone
 *   public/icons/*-v2*.png          every raster the manifest/layout references
 *   public/favicon.ico              16/32/48 fallback for /favicon.ico probes
 * (No src/app/icon.png: metadata.icons in layout.tsx is the single source.)
 *
 * Run: `node scripts/generate-icons.mjs` (uses sharp, installed with Next).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const ACCENT = "#FF7A1A";
const INK = "#0A0A0B";

// lucide-react/dist/esm/icons/feather.mjs (24×24 grid, round caps/joins)
const FEATHER = [
  "M14.086 18.412A2 2 0 0 1 12.67 19H5v-7.672a2 2 0 0 1 .586-1.414L11.75 3.75a6 6 0 1 1 8.49 8.49z",
  "M16 8 2 22",
  "M17.488 15H9",
];

/**
 * @param {object} o
 * @param {number} o.glyph   glyph box as a fraction of the 512 canvas
 * @param {number} o.stroke  stroke width in 24-grid units (Lucide default 2)
 * @param {boolean} o.rounded  rounded tile with transparent corners vs full bleed
 */
function svg({ glyph, stroke, rounded }) {
  const size = 512;
  const box = size * glyph;
  const scale = box / 24;
  const offset = (size - box) / 2;
  const tile = rounded
    ? `<rect width="${size}" height="${size}" rx="${size * 0.225}" fill="${ACCENT}"/>`
    : `<rect width="${size}" height="${size}" fill="${ACCENT}"/>`;
  const paths = FEATHER.map((d) => `<path d="${d}"/>`).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}">${tile}<g transform="translate(${offset} ${offset}) scale(${scale})" fill="none" stroke="${INK}" stroke-width="${stroke}" stroke-linecap="round" stroke-linejoin="round">${paths}</g></svg>\n`;
}

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const icons = join(root, "public", "icons");
mkdirSync(icons, { recursive: true });

const variants = {
  // App/launcher tile.
  standard: svg({ glyph: 0.6, stroke: 1.75, rounded: true }),
  // Maskable: OS crops to any shape within the centre 80% circle.
  maskable: svg({ glyph: 0.5, stroke: 1.75, rounded: false }),
  // iOS rounds the tile itself; transparency would turn black.
  apple: svg({ glyph: 0.6, stroke: 1.75, rounded: false }),
  // Tiny sizes: bigger glyph, heavier stroke so it survives 16px.
  favicon: svg({ glyph: 0.74, stroke: 2.4, rounded: true }),
};

writeFileSync(join(icons, "logo.svg"), variants.standard);
writeFileSync(join(icons, "logo-maskable.svg"), variants.maskable);

// Versioned names (cache-buster): /icons/* is served `immutable` for a year,
// so a changed mark MUST ship under a new filename — never overwrite in place.
// Bump ICON_VERSION (and the references in layout.tsx, manifest.webmanifest,
// sw.js, shell components) whenever the mark changes.
const ICON_VERSION = "v2";
const v = (name) => `public/icons/${name.replace("{v}", ICON_VERSION)}`;

const renders = [
  [v("icon-{v}-512.png"), "standard", 512],
  [v("icon-{v}-192.png"), "standard", 192],
  [v("app-icon-{v}.png"), "standard", 256],
  [v("icon-maskable-{v}-512.png"), "maskable", 512],
  [v("icon-maskable-{v}-192.png"), "maskable", 192],
  [v("apple-touch-icon-{v}.png"), "apple", 180],
  [v("icon-{v}-48.png"), "favicon", 48],
  [v("icon-{v}-32.png"), "favicon", 32],
  [v("favicon-{v}-32.png"), "favicon", 32],
  [v("icon-{v}-16.png"), "favicon", 16],
];

/** Rasterise at high density, then downsample: crisp edges at every size. */
function render(variant, size) {
  return sharp(Buffer.from(variants[variant]), { density: 72 * Math.max(1, (size * 4) / 512) })
    .resize(size, size)
    .png({ compressionLevel: 9 })
    .toBuffer();
}

for (const [file, variant, size] of renders) {
  writeFileSync(join(root, file), await render(variant, size));
  console.log(`${file} (${size}px, ${variant})`);
}

// public/favicon.ico — PNG-in-ICO (Vista+ / every modern browser), 16/32/48.
// Unversioned by necessity (browsers probe /favicon.ico); it is NOT under the
// immutable /icons/ path, so it revalidates normally.
const icoSizes = [16, 32, 48];
const pngs = await Promise.all(icoSizes.map((size) => render("favicon", size)));
const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0); // reserved
header.writeUInt16LE(1, 2); // type: icon
header.writeUInt16LE(pngs.length, 4);
let offset = 6 + 16 * pngs.length;
const entries = pngs.map((png, i) => {
  const e = Buffer.alloc(16);
  e.writeUInt8(icoSizes[i] % 256, 0); // width (0 = 256)
  e.writeUInt8(icoSizes[i] % 256, 1); // height
  e.writeUInt8(0, 2); // palette
  e.writeUInt8(0, 3); // reserved
  e.writeUInt16LE(1, 4); // colour planes
  e.writeUInt16LE(32, 6); // bpp
  e.writeUInt32LE(png.length, 8);
  e.writeUInt32LE(offset, 12);
  offset += png.length;
  return e;
});
writeFileSync(join(root, "public", "favicon.ico"), Buffer.concat([header, ...entries, ...pngs]));
console.log(`public/favicon.ico (${icoSizes.join("/")}px, favicon)`);
