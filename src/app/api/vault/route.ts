import { NextRequest, NextResponse } from "next/server";
import { execFile } from "node:child_process";
import { mkdir, writeFile, chmod } from "node:fs/promises";
import path from "node:path";

import { vaultDir } from "@/lib/vault/paths";

/**
 * POST /api/vault — store a credential OUT of band: it never enters any
 * transcript, log, or the thread. Body: { key: string, value: string }.
 *
 * If the `hermes vault` CLI supports a non-interactive write, shell out to it
 * (value piped via stdin, never argv — argv is visible in process listings).
 * The current CLI (`vault add`) is interactive-only, so the fallback writes
 * `<HERMES_HOME>/vault/pwa-secrets/<sanitized-key>` with mode 600 (dir 700).
 * Response: { ok: true, key } — the value is never echoed or logged.
 */

function run(cmd: string, args: string[], timeoutMs = 5000, stdin?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(cmd, args, { timeout: timeoutMs }, (error, stdout) => {
      if (error) reject(error);
      else resolve(String(stdout ?? ""));
    });
    if (stdin !== undefined && child.stdin) {
      child.stdin.end(stdin);
    }
  });
}

/** Does the CLI expose a non-interactive write (explicit value flags/stdin)? */
async function cliSupportsWrite(): Promise<string | null> {
  try {
    const help = await run("hermes", ["vault", "--help"]);
    // A candidate write subcommand by name; `add` (the current one) is
    // intentionally last — it is interactive-only and its help will not
    // advertise a value flag.
    const sub = /\b(set|put|write|store|import|add)\b/.exec(help)?.[1];
    if (!sub) return null;
    const subHelp = await run("hermes", ["vault", sub, "--help"]);
    const nonInteractive =
      /--(value|secret|password|from-stdin)\b/i.test(subHelp) || /\bstdin\b/i.test(subHelp);
    return nonInteractive ? sub : null;
  } catch {
    return null;
  }
}

function sanitizeKey(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 128);
  if (!cleaned || cleaned === "." || cleaned === "..") return "unnamed";
  return cleaned;
}

export async function POST(request: NextRequest) {
  let body: { key?: unknown; value?: unknown };
  try {
    body = (await request.json()) as { key?: unknown; value?: unknown };
  } catch {
    return NextResponse.json({ ok: false, reason: "invalid JSON body" }, { status: 400 });
  }

  const rawKey = typeof body.key === "string" ? body.key : "";
  const value = typeof body.value === "string" ? body.value : "";
  if (!rawKey.trim() || !value.trim()) {
    return NextResponse.json({ ok: false, reason: "key and value are required" }, { status: 400 });
  }

  const key = sanitizeKey(rawKey);

  // 1) CLI path (if it ever grows a non-interactive write). Value via stdin.
  const sub = await cliSupportsWrite();
  if (sub) {
    try {
      await run("hermes", ["vault", sub, key], 10_000, value);
      return NextResponse.json({ ok: true, key }, { headers: { "Cache-Control": "no-store" } });
    } catch {
      // Fall through to the file vault.
    }
  }

  // 2) File vault: <vaultDir()>/pwa-secrets/<key>, mode 600 (dir 700).
  try {
    const vault = vaultDir();
    const dir = path.join(vault, "pwa-secrets");
    const file = path.join(dir, key);
    await mkdir(vault, { recursive: true, mode: 0o700 });
    await chmod(vault, 0o700);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await chmod(dir, 0o700);
    await writeFile(file, `${value}\n`, { encoding: "utf8", mode: 0o600 });
    await chmod(file, 0o600);
    return NextResponse.json({ ok: true, key }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json(
      { ok: false, reason: "could not store the credential" },
      { status: 502, headers: { "Cache-Control": "no-store" } }
    );
  }
}

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
