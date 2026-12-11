import { readFileSync } from "node:fs";
import path from "node:path";

/**
 * Build id of the bundle THIS server process serves. Captured once at boot
 * (instrumentation) so a `.next` swapped on disk before the restart does not
 * make an old process claim the new id — clients would reload into the old
 * server and miss the real update. Falls back to a lazy read.
 */
const KEY = "__hermesBuildId" as const;
type Holder = typeof globalThis & { [KEY]?: string | null };

function readBuildIdFile(): string | null {
  try {
    const id = readFileSync(path.join(process.cwd(), ".next", "BUILD_ID"), "utf8").trim();
    return id || null;
  } catch {
    return null;
  }
}

export function captureBuildId(): void {
  const holder = globalThis as Holder;
  if (holder[KEY] === undefined) holder[KEY] = readBuildIdFile();
}

export function getBuildId(): string | null {
  captureBuildId();
  return (globalThis as Holder)[KEY] ?? null;
}
