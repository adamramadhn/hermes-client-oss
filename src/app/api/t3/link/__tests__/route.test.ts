import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { POST } from "@/app/api/t3/link/route";
import { aksesUntukPath } from "@/lib/access/policy";
import { defaultT3LinkTokenFile, readT3LinkToken } from "@/lib/t3/link-auth";

// Kredensial dummy khusus tes; berkas token asli tidak pernah disentuh.
const TOKEN = "test-t3-link-token-dummy";
const THREAD = "00000000-0000-4000-8000-000000000001";

let dir: string;
let tokenFile: string;

function req(init: { auth?: string | null; body?: string } = {}) {
  const headers = new Headers({ "content-type": "application/json" });
  if (init.auth !== null) headers.set("authorization", init.auth ?? `Bearer ${TOKEN}`);
  return new NextRequest("http://localhost/api/t3/link", {
    method: "POST",
    headers,
    body: init.body ?? JSON.stringify({ session_id: "sess-1", thread_id: THREAD, title: "Uji" }),
  });
}

async function linksOnDisk(): Promise<string | null> {
  try {
    return await readFile(join(dir, "vault", "pwa-t3-links.json"), "utf8");
  } catch {
    return null;
  }
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "t3link-"));
  tokenFile = join(dir, "t3-link-token");
  vi.stubEnv("HERMES_HOME", dir);
  vi.stubEnv("T3_LINK_TOKEN_FILE", tokenFile);
  await writeFile(tokenFile, `${TOKEN}\n`, { mode: 0o600 });
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

describe("POST /api/t3/link: bearer wajib (gagal-tertutup)", () => {
  it("tanpa header Authorization → 401, tidak menulis link", async () => {
    const res = await POST(req({ auth: null }));
    expect(res.status).toBe(401);
    expect(await linksOnDisk()).toBeNull();
  });

  it("token salah → 401, tidak menulis link", async () => {
    const res = await POST(req({ auth: "Bearer salah" }));
    expect(res.status).toBe(401);
    expect(await linksOnDisk()).toBeNull();
  });

  it("skema bukan Bearer → 401", async () => {
    expect((await POST(req({ auth: `Basic ${TOKEN}` }))).status).toBe(401);
  });

  it("token widget tidak berlaku (token terpisah)", async () => {
    const widgetFile = join(dir, "pwa-widget-token");
    await writeFile(widgetFile, "token-widget-dummy\n");
    vi.stubEnv("WIDGET_TOKEN_FILE", widgetFile);
    expect((await POST(req({ auth: "Bearer token-widget-dummy" }))).status).toBe(401);
  });

  it("berkas token hilang → ditolak (503), walau header Bearer ada", async () => {
    await rm(tokenFile);
    const res = await POST(req());
    expect(res.status).toBe(503);
    expect(await linksOnDisk()).toBeNull();
  });

  it("berkas token kosong / hanya spasi → ditolak; Bearer kosong tidak lolos", async () => {
    await writeFile(tokenFile, "  \n");
    expect((await POST(req())).status).toBe(503);
    expect((await POST(req({ auth: "Bearer " }))).status).toBe(503);
    expect(await linksOnDisk()).toBeNull();
  });

  it("berkas token tak terbaca (direktori) → ditolak", async () => {
    vi.stubEnv("T3_LINK_TOKEN_FILE", dir);
    expect((await POST(req())).status).toBe(503);
  });

  it("HERMES_HOME tidak sah tanpa override → ditolak", async () => {
    vi.stubEnv("T3_LINK_TOKEN_FILE", "");
    vi.stubEnv("HERMES_HOME", "relatif");
    expect((await POST(req())).status).toBe(503);
  });

  it("bearer diperiksa SEBELUM body dibaca: body rusak tanpa token → 401, bukan 400", async () => {
    const res = await POST(req({ auth: null, body: "{bukan json" }));
    expect(res.status).toBe(401);
  });

  it("token benar → 200 dan link ditulis", async () => {
    const res = await POST(req());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, threads: [THREAD] });
    const saved = JSON.parse((await linksOnDisk())!) as { links: { session_id: string; thread_id: string }[] };
    expect(saved.links).toEqual([expect.objectContaining({ session_id: "sess-1", thread_id: THREAD })]);
  });

  it("token benar + body rusak → 400 (validasi tetap jalan setelah auth)", async () => {
    expect((await POST(req({ body: "{bukan json" }))).status).toBe(400);
  });
});

describe("token link T3", () => {
  it("berkas bawaan = <HERMES_HOME>/vault/t3-link-token, dihitung per panggilan", () => {
    vi.stubEnv("HERMES_HOME", "/var/lib/hermes-pwa");
    expect(defaultT3LinkTokenFile()).toBe("/var/lib/hermes-pwa/vault/t3-link-token");
  });

  it("readT3LinkToken: di-trim; null bila hilang", async () => {
    expect(await readT3LinkToken()).toBe(TOKEN);
    await rm(tokenFile);
    expect(await readT3LinkToken()).toBeNull();
  });
});

describe("policy", () => {
  it("/api/t3/link bukan publik dan bukan CF Access: kelas bearer sendiri", () => {
    expect(aksesUntukPath("/api/t3/link")).not.toBe("publik");
    expect(aksesUntukPath("/api/t3/link")).toBe("bearer-t3-link");
  });
});

describe("token terpisah: tidak saling berlaku antar kelas bearer", () => {
  const WIDGET_TOKEN = "test-widget-token-dummy";

  it("rute widget MENOLAK token link T3 (dan menerima token widget sendiri)", async () => {
    const { handleWidgetAction } = await import("@/lib/widget/handlers");
    const { createRateLimiter } = await import("@/lib/widget/rate-limit");
    const mk = (auth: string) =>
      new Request("http://localhost/api/widget/action", {
        method: "POST",
        headers: { authorization: auth, "content-type": "application/json", "x-forwarded-for": "10.0.0.1" },
        body: JSON.stringify({}),
      });
    const deps = {
      readToken: async () => WIDGET_TOKEN,
      limiter: createRateLimiter(1000, 60_000),
      runControl: vi.fn(),
    };
    expect((await handleWidgetAction(mk(`Bearer ${TOKEN}`), deps)).status).toBe(401);
    // Token widget lolos autentikasi (body tak valid → 400, bukan 401).
    expect((await handleWidgetAction(mk(`Bearer ${WIDGET_TOKEN}`), deps)).status).toBe(400);
    expect(deps.runControl).not.toHaveBeenCalled();
  });

  it("rute widget lewat berkas token sungguhan: token link T3 ditolak", async () => {
    const { readWidgetToken, bearerMatches } = await import("@/lib/widget/auth");
    const widgetFile = join(dir, "pwa-widget-token");
    await writeFile(widgetFile, `${WIDGET_TOKEN}\n`, { mode: 0o600 });
    vi.stubEnv("WIDGET_TOKEN_FILE", widgetFile);
    const expected = await readWidgetToken();
    expect(bearerMatches(`Bearer ${TOKEN}`, expected)).toBe(false);
    expect(bearerMatches(`Bearer ${WIDGET_TOKEN}`, expected)).toBe(true);
  });

  it("/api/t3/link MENOLAK token widget walau berkas widget ada; token sendiri tetap lolos", async () => {
    const widgetFile = join(dir, "pwa-widget-token");
    await writeFile(widgetFile, `${WIDGET_TOKEN}\n`, { mode: 0o600 });
    vi.stubEnv("WIDGET_TOKEN_FILE", widgetFile);
    expect((await POST(req({ auth: `Bearer ${WIDGET_TOKEN}` }))).status).toBe(401);
    expect(await linksOnDisk()).toBeNull();
    expect((await POST(req())).status).toBe(200);
  });
});
