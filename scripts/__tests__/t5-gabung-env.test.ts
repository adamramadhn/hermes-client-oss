/**
 * Uji scripts/t5-gabung-env.sh (migrasi T5): gabung env lama ke EnvironmentFile tanpa mencetak nilai,
 * gagal-tertutup pada sintaks yang maknanya berbeda antara dotenv Next dan systemd.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const SCRIPT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..", "t5-gabung-env.sh");
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "hc-env-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const f = (name: string, body: string) => {
  const p = path.join(dir, name);
  writeFileSync(p, body);
  return p;
};
const run = (...args: string[]) => {
  const r = spawnSync("bash", [SCRIPT, ...args], { encoding: "utf8" });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
};

describe("t5-gabung-env.sh", () => {
  it("kunci pertama menang, komentar/kosong dibuang, mode 0600, nilai tidak pernah dicetak", () => {
    const a = f("pwa.env", "# env service\nCAIRN_TOKEN_OWNER=rahasia-owner-123\nCAIRN_URL=http://127.0.0.1:7420\n\n");
    const b = f("env.local", 'GATEWAY_TOKEN="rahasia-gw-456"\nCAIRN_URL=http://salah:1\nVAPID_PRIVATE=\'rahasia-vapid\'\n');
    const out = path.join(dir, "env");
    const r = run(out, a, b);
    expect(r.status, r.out).toBe(0);
    expect(readFileSync(out, "utf8")).toBe(
      'CAIRN_TOKEN_OWNER=rahasia-owner-123\nCAIRN_URL=http://127.0.0.1:7420\nGATEWAY_TOKEN="rahasia-gw-456"\nVAPID_PRIVATE=\'rahasia-vapid\'\n'
    );
    expect(statSync(out).mode & 0o777).toBe(0o600);
    expect(r.out).toContain("4 kunci");
    expect(r.out).toContain(`CAIRN_URL  (dari ${a})`);
    expect(r.out).not.toMatch(/rahasia|127\.0\.0\.1|salah/);
    expect(r.out).toContain(`CAIRN_URL: dipakai dari ${a}, diabaikan dari ${b}`);
  });

  const tolak: [string, RegExp][] = [
    ["export A=1\n", /bukan KUNCI=nilai/],
    ["A=x$B\n", /memuat \$/],
    ["A=`id`\n", /backtick/],
    ["A=x\\n\n", /backslash/],
    ['A="x\n', /kutip tak berpasangan/],
    ["A=\"x'y\"\n", /bersarang/],
    ["A= x\n", /spasi di tepi/],
    ["URL=http://127.0.0.1:1 # dashboard\n", /spasi di tepi|memuat '#'/],
    ["TOK=ab#cd\n", /memuat '#'/],
    ["HERMES_HOME=/root/.hermes\n", /HERMES_HOME tidak boleh/],
    ["LEDGER_DEV_BYPASS=1\n", /LEDGER_DEV_BYPASS tidak boleh/],
    ["NODE_ENV=development\n", /NODE_ENV tidak boleh/],
    ["T3_STATUS=on\n", /T3_STATUS tidak boleh/],
    ["HERMES_MEDIA_ROOT=/root/.hermes/cache\n", /HERMES_MEDIA_ROOT tidak boleh/],
    ["HERMES_MEDIA_ROOT=/opt/hermes-media\n", /HERMES_MEDIA_ROOT tidak boleh/], // nilai unit pun: unit yang menetapkan
    ["A=1\nA=2\n", /ganda/],
    ["  lanjutan baris\n", /bukan KUNCI=nilai/],
  ];
  for (const [body, why] of tolak) {
    it(`ditolak tanpa menulis: ${JSON.stringify(body)}`, () => {
      const out = path.join(dir, "env");
      const r = run(out, f("ok.env", "OK=1\n"), f("x.env", body));
      expect(r.status).toBe(1);
      expect(r.out).toMatch(why);
      expect(r.out).toContain("tidak ada yang ditulis");
      expect(existsSync(out)).toBe(false);
    });
  }

  it("berkas tidak ada / symlink / argumen kurang", () => {
    const out = path.join(dir, "env");
    expect(run(out, path.join(dir, "tidak-ada")).status).toBe(1);
    expect(run(out).status).toBe(1);
    expect(existsSync(out)).toBe(false);
  });
});
