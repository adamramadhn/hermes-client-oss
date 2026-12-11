/**
 * Pixel-cat mascot DATA — ported verbatim from the owner's own project
 * (approved design; generated, do not hand-edit poses or colours).
 * Pose grids are 20 rows × 20 chars of ROLE letters (B/D/W/E/P/N/K) plus
 * global prop letters (Y/R/L/…) resolved through PAL.
 */

export const PAL: Record<string, string> = {
  K:"#241407", // outline gelap hangat
  B:"#ff7a1a", // badan — accent brand
  D:"#b9540e", // belang / bayangan oranye tua
  W:"#f6e8cf", // krem (perut, moncong, kaki)
  Y:"#ffd166", // mata / aksen kuning
  E:"#241407", // pupil
  R:"#e5484d", // mulut terbuka / keringat error
  G:"#8e8e98", // badan kelabu
  M:"#55555e", // belang kelabu tua
  T:"#34343c", // badan tuxedo
  N:"#ff8fa3", // hidung & dalam telinga (pink)
  P:"#fbfaf5", // putih bersih (ebad tuxedo)
  L:"#c3c7d1", // tutup laptop (perak)
  V:"#e8b23a", // mata emas khusus tuxedo
  O:"#6e6e7c", // outline terang khusus tuxedo (agar siluet hitam terbaca di latar gelap)
};

/**
 * Demo poses (verbatim) + PWA-derived poses (sapa/dengar/bicara — NOT in the
 * demo; derived from `idle` in the same style, see the block after POSES).
 */
export type PoseKey =
  | "idle"
  | "pikir"
  | "tanya"
  | "kerja"
  | "sukses"
  | "error"
  | "tidur"
  | "sapa"
  | "dengar"
  | "bicara";

/* DUDUK: kepala chibi besar, mata bulat berkilau, pipi merona, ekor tebal tegak di kanan */
const IDLE: readonly string[] = [
"....................",
"...K..........K.....",
"..KBK........KBK....",
"..KBBK......KBBK....",
".KBNBBK....KBBNBK...",
".KBNNBBKKKKBBNNBK...",
".KBBBBBDBBDBBBBBK...",
".KBBBBBBBBBBBBBBK...",
"KBBBPEBBBBBBPEBBBK..",
"KBBBEEBBBBBBEEBBBK..",
"KBBNNBBWNNWBBNNBBK..",
".KBBBBBBKKBBBBBBKKK.",
"..KBBBBBBBBBBBBKKBBK",
"...KBBWWWWWWBBKKBBBK",
"..KBBWWWWWWWWBBKDDDK",
"..KBBWWWWWWWWBBKBBK.",
"..KBWWKBBBBKWWBDBK..",
"...KKKKKKKKKKKKKK...",
"....................",
"....................",
];

export const POSES: Record<PoseKey, readonly string[]> = {
idle: IDLE,
/* PIKIR (memproses): duduk normal, mata melirik ke atas, mulut "hmm" 1px; gelembung pikiran = overlay */
pikir: [
"....................",
"...K..........K.....",
"..KBK........KBK....",
"..KBBK......KBBK....",
".KBNBBK....KBBNBK...",
".KBNNBBKKKKBBNNBK...",
".KBBBBBDBBDBBBBBK...",
".KBBPEBBBBBBPEBBK...",
"KBBBEEBBBBBBEEBBBK..",
"KBBBBBBBBBBBBBBBBK..",
"KBBNNBBWNNWBBNNBBK..",
".KBBBBBBBKBBBBBBKKK.",
"..KBBBBBBBBBBBBKKBBK",
"...KBBWWWWWWBBKKBBBK",
"..KBBWWWWWWWWBBKDDDK",
"..KBBWWWWWWWWBBKBBK.",
"..KBWWKBBBBKWWBDBK..",
"...KKKKKKKKKKKKKK...",
"....................",
"....................",
],
/* TANYA (konfirmasi): duduk normal, mata melirik ke atas ke tanda tanya, kaki di tanah, ekor sama seperti duduk */
tanya: [
"....................",
"...K..........K.....",
"..KBK........KBK....",
"..KBBK......KBBK....",
".KBNBBK....KBBNBK...",
".KBNNBBKKKKBBNNBK...",
".KBBBBBDBBDBBBBBK...",
".KBBPEBBBBBBPEBBK...",
"KBBBEEBBBBBBEEBBBK..",
"KBBBBBBBBBBBBBBBBK..",
"KBBNNBBWNNWBBNNBBK..",
".KBBBBBBKKBBBBBBKKK.",
"..KBBBBBBBBBBBBKKBBK",
"...KBBWWWWWWBBKKBBBK",
"..KBBWWWWWWWWBBKDDDK",
"..KBBWWWWWWWWBBKBBK.",
"..KBWWKBBBBKWWBDBK..",
"...KKKKKKKKKKKKKK...",
"....................",
"....................",
],
/* KERJA: duduk di balik laptop, kelopak turun fokus, kaki di tepi laptop mengetik, ekor mengibas */
kerja: [
"...K..........K.....",
"..KBK........KBK....",
"..KBBK......KBBK....",
".KBNBBK....KBBNBK...",
".KBNNBBKKKKBBNNBK...",
".KBBBBBDBBDBBBBBK...",
".KBBBBBBBBBBBBBBK...",
"KBBBKKBBBBBBKKBBBK..",
"KBBBPEBBBBBBPEBBBK..",
"KBBBBBBWNNWBBBBBBKK.",
".KBBBBBBKKBBBBBBKBBK",
"..KBBBBBBBBBBBBKBBBK",
"...KBWWBBBBWWBKKDDDK",
"...LLLLLLLLLLLL.BBK.",
"...LLLLLYYLLLLL.BBK.",
"...LLLLLYYLLLLLDBK..",
"...LLLLLLLLLLLL.K...",
"..MMMMMMMMMMMMMM....",
"..KKKKKKKKKKKKKK....",
"....................",
],
/* SUKSES: dua kaki depan terangkat, mulut terbuka; mata berkilau bergantian dengan ^ ^ */
sukses: [
"....................",
"...K..........K.....",
"..KBK........KBK....",
"..KBBK......KBBK....",
".KBNBBK....KBBNBK...",
".KBNNBBKKKKBBNNBK...",
".KBBBBBDBBDBBBBBK...",
".KBBBBBBBBBBBBBBK...",
"KBBBPEBBBBBBPEBBBK..",
"KBBBEEBBBBBBEEBBBK..",
"KBBNNBBWNNWBBNNBBK..",
"WWBBBBBWRRWBBBBBWWK.",
"WWKBBBBBBBBBBBBKWWK.",
"KBBKBBWWRRWWBBKBBKK.",
".KBBBWWWWWWWWBBBKKBK",
"..KBBWWWWWWWWBBKKBBK",
"...KBWWKKKKWWBKBBDK.",
"....KKK....KKK.KKK..",
"....................",
"....................",
],
/* ERROR: busung lapar ala kucing halloween — punggung melengkung, bulu & ekor berdiri, mendesis */
error: [
"....................",
"................K.K.",
"...........K.K.KBKBK",
"..........KBKBKKBBBK",
"K.....K..KBBBBBKBDBK",
"BK...KBKKBBBBBBBBBBK",
"BBKKKBBKBBBBBBBBBBBK",
"BNBBBNBBBBDBBDBBBBK.",
"BBBBBBBBBBBBBBBBBBK.",
"BYYBYYBBBBBBBBBBBK..",
"BYEBEYBBBBBBBBBBK...",
"BBBNBBBBKKKKKBBBK...",
"BWRRRWBK....KBBBK...",
"KBBBBBK.....KBBKBK..",
".KBKBK......KBKKBK..",
".KWKWK......KWKKWK..",
"..K.K........K..K...",
"....................",
"....................",
"....................",
],
/* TIDUR: menggulung jadi bola, mata terpejam, pipi merona, ekor melingkar ke depan wajah */
tidur: [
"....................",
"....................",
"....................",
"....................",
"....................",
"....K...K...........",
"...KBK.KBK..........",
"...KBBKBBK..........",
"..KBNBBBNBKKKKKK....",
"..KBBBBBBBBBBBBBK...",
".KBBBBBBBBBBBBBBBK..",
".KBKKBBKKBBBBBDBBK..",
".KBNWNWNBBBBBBBBBK..",
".KBBWWWWBBBBBDBBBBK.",
"KBKKKKKKKKKKKKKBBBK.",
"KBBDBBDBBDBBDBBBBK..",
".KKKKKKKKKKKKKKKK...",
"....................",
"....................",
"....................",
],
/* ---- PWA-derived (bukan dari demo) ---- */
/* SAPA: turunan DUDUK — kaki depan kiri si kucing (kanan layar) terangkat di
   samping pipi ala maneki-neko: telapak krem 3px + "kacang" pink, lengan
   miring ke badan menutup pangkal ekor; kaki itu hilang dari lantai.
   Lambaian (telapak naik 1px) + mulut "halo" = overlay di frameFor. */
sapa: [
"....................",
"...K..........K.....",
"..KBK........KBK....",
"..KBBK......KBBK....",
".KBNBBK....KBBNBKKK.",
".KBNNBBKKKKBBNNKWWWK",
".KBBBBBDBBDBBBBKWNWK",
".KBBBBBBBBBBBBBKWWWK",
"KBBBPEBBBBBBPEBBKBBK",
"KBBBEEBBBBBBEEBBKBBK",
"KBBNNBBWNNWBBNNKBBK.",
".KBBBBBBKKBBBBBKBBK.",
"..KBBBBBBBBBBBBKKKKK",
"...KBBWWWWWWBBKKBBBK",
"..KBBWWWWWWWWBBKDDDK",
"..KBBWWWWWWWWBBKBBK.",
"..KBWWKBBBBBBBBDBK..",
"...KKKKKKKKKKKKKK...",
"....................",
"....................",
],
/* DENGAR (hands-free, user bicara): grid DUDUK + gelombang suara = overlay */
dengar: IDLE,
/* BICARA (hands-free, balasan dibacakan): grid DUDUK + mulut buka-tutup = overlay */
bicara: IDLE,
};

export type PaletteRole = "body" | "shade" | "cream" | "eye" | "sparkle" | "noseBlush" | "outline";
export type Palette = Record<PaletteRole, string>;

export const ROLE_LETTER: Record<PaletteRole, string> = {body:"B", shade:"D", cream:"W", eye:"E", sparkle:"P", noseBlush:"N", outline:"K"};

export type MascotVariant = "tabi" | "abu" | "tux";

/** Default palette per variant (CATS[].defaults in the demo). */
export const DEFAULT_PALETTES: Record<MascotVariant, Palette> = {
  tabi: {body:"#ff7a1a", shade:"#b9540e", cream:"#f6e8cf", eye:"#241407", sparkle:"#fbfaf5", noseBlush:"#ff8fa3", outline:"#241407"},
  abu: {body:"#8e8e98", shade:"#8e8e98", cream:"#f6e8cf", eye:"#241407", sparkle:"#fbfaf5", noseBlush:"#ff8fa3", outline:"#241407"},
  tux: {body:"#34343c", shade:"#34343c", cream:"#fbfaf5", eye:"#e8b23a", sparkle:"#fbfaf5", noseBlush:"#ff8fa3", outline:"#6e6e7c"},
};

export const VARIANT_NAMES: Record<MascotVariant, string> = {
  tabi: "Tabi Oren",
  abu: "Kucing Abu",
  tux: "Tuxedo",
};

/* Effect patches — ARRAY OF ROW-STRINGS (overlay() iterates rows). */
export const QSHAPE = ["KKK","..K",".K.",".K.","...",".K."];
export const SPARK: readonly (readonly string[])[] = [[".Y.","YWY",".Y."],[".W.","WYW",".W."]];
export const ZSMALL = ["YYY","..Y","YYY"];
export const ZBIG   = ["YYYY","..Y.",".Y..","YYYY"];
export const SWEAT  = ["R","W","R","W"];
/* PWA-derived patches (row-strings, same rule). */
export const PAW_UP = [".KKK", "KWWWK", "KWNWK", "KWWWK", "BKBBK"]; // sapa: paw 1px higher (overlay at 15,3)
export const WAVE_NEAR = ["Y", "Y"]; // dengar: inner sound tick (overlay at 17,5)
export const WAVE_FAR = ["Y", "Y", "Y", "Y"]; // dengar: outer tick (overlay at 19,4), 1px gap
