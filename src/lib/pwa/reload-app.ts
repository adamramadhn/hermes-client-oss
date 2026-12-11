/**
 * Memuat ulang aplikasi dengan bundle terbaru: minta service worker memeriksa
 * versi baru (dibatasi waktu, best-effort), lalu muat ulang halaman. SW Hermes
 * network-first + skipWaiting, jadi reload setelah update() mengambil JS baru.
 * Dipanggil hanya dari aksi pengguna (tombol), tidak pernah otomatis.
 */
export interface ReloadAppDeps {
  getRegistration?: () => Promise<{ update(): Promise<unknown> } | undefined | null>;
  reload?: () => void;
  timeoutMs?: number;
}

export async function reloadApp(deps: ReloadAppDeps = {}): Promise<void> {
  const getRegistration =
    deps.getRegistration ??
    (() =>
      typeof navigator !== "undefined" && "serviceWorker" in navigator
        ? navigator.serviceWorker.getRegistration()
        : Promise.resolve(undefined));
  const reload = deps.reload ?? (() => window.location.reload());
  const timeoutMs = deps.timeoutMs ?? 3_000;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      (async () => {
        const reg = await getRegistration();
        await reg?.update();
      })(),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
      }),
    ]);
  } catch {
    // Offline / redirect Access pada sw.js: tetap muat ulang (network-first).
  } finally {
    if (timer) clearTimeout(timer);
  }
  reload();
}
