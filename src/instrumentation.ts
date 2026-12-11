/** Next.js server boot hook (Node runtime only): notifier gateway + pemantau push approval Cairn. */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { captureBuildId } = await import("@/lib/build/build-id");
  captureBuildId();
  // Widget summary "running": observe events from boot (subscribe only, no connect).
  const { startActivityTracker } = await import("@/lib/gateway/activity-server");
  startActivityTracker();
  const { startNotifier } = await import("@/lib/gateway/notifier");
  startNotifier();
  // Push approval Cairn: hanya server Node yang melayani (bukan `next build`);
  // satu per proses (globalThis) dan satu per mesin (lockfile).
  if (process.env.NEXT_PHASE !== "phase-production-build") {
    const { startLedgerPush } = await import("@/lib/ledger-push/watcher");
    startLedgerPush();
  }
}
