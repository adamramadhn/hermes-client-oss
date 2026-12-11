import { spawnSync } from "node:child_process";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

/**
 * Pengaman URL scripts/cairn-seed.sh. Dijalankan TANPA token apa pun dan
 * dengan env bersih, jadi URL yang lolos berhenti di "CAIRN_TOKEN_OWNER belum
 * di-set" (exit 2) sebelum ada koneksi jaringan.
 */
const SCRIPT = join(process.cwd(), "scripts", "cairn-seed.sh");
const LOLOS_GUARD = "cairn-seed: CAIRN_TOKEN_OWNER belum di-set";

function seed(cairnUrl: string | undefined) {
  const env: Record<string, string> = { PATH: process.env.PATH ?? "/usr/bin:/bin" };
  if (cairnUrl !== undefined) env.CAIRN_URL = cairnUrl;
  const r = spawnSync("bash", [SCRIPT], { env: env as NodeJS.ProcessEnv, encoding: "utf8", timeout: 10_000 });
  return { code: r.status, stderr: r.stderr.trim() };
}

describe("scripts/cairn-seed.sh: pengaman CAIRN_URL", () => {
  it.each([
    ["http://127.0.0.1:07420", "port 7420"],
    ["http://127.0.0.1:x@host-lain:7999", "harus persis"],
    ["http://127.0.0.1:7420", "port 7420"],
    ["http://localhost:7420", "port 7420"],
    ["http://localhost:0007420", "harus persis"], // > 5 digit
    ["http://127.0.0.1:7420/", "harus persis"],
    ["http://127.0.0.1:7421/", "harus persis"],
    ["http://127.0.0.1:7421?x", "harus persis"],
    ["http://127.0.0.1:7421#", "harus persis"],
    ["http://127.0.0.1:7421@host-lain:7421", "harus persis"],
    ["http://user@127.0.0.1:7421", "harus persis"],
    ["https://127.0.0.1:7421", "harus persis"],
    ["http://[::1]:7421", "harus persis"],
    ["http://127.0.0.2:7421", "harus persis"],
    ["http://127.0.0.1", "harus persis"],
    ["http://127.0.0.1:7421\nhttp://host-lain:7999", "harus persis"],
    ["http://127.0.0.1:99999", "di luar 1-65535"],
    ["http://127.0.0.1:00", "di luar 1-65535"],
  ])("menolak %j", (url, alasan) => {
    const r = seed(url);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain(alasan);
    expect(r.stderr).not.toContain(LOLOS_GUARD);
  });

  it.each([["http://127.0.0.1:7421"], ["http://localhost:7421"], ["http://127.0.0.1:07421"], [undefined], [""]])(
    "menerima %j (kosong/absen = default :7421; lalu berhenti karena token tidak di-set)",
    (url) => {
      const r = seed(url);
      expect(r.code).toBe(2);
      expect(r.stderr).toBe(LOLOS_GUARD);
    }
  );
});
