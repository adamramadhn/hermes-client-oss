import { beforeEach, describe, expect, it, vi } from "vitest";

// fs tiruan di memori: tes tidak pernah menyentuh /root/.hermes.
const disk = new Map<string, string>();
vi.mock("node:fs/promises", () => ({
  mkdir: vi.fn(async () => undefined),
  chmod: vi.fn(async () => undefined),
  readFile: vi.fn(async (p: string) => {
    const v = disk.get(p);
    if (v === undefined) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    return v;
  }),
  writeFile: vi.fn(async (p: string, data: string) => {
    disk.set(p, data);
  }),
  open: vi.fn(async (p: string) => ({
    writeFile: async (data: string) => {
      disk.set(p, data);
    },
    sync: async () => undefined,
    close: async () => undefined,
  })),
  rename: vi.fn(async (from: string, to: string) => {
    disk.set(to, disk.get(from)!);
    disk.delete(from);
  }),
  unlink: vi.fn(async (p: string) => {
    disk.delete(p);
  }),
}));

import { addLink, MAX_T3_LINKS, t3LinksPath } from "@/lib/t3/links";

const T3_LINKS_PATH = t3LinksPath();

const tid = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;

describe("addLink: berkas link dibatasi (POST /api/t3/link dijaga bearer, tetap dibatasi)", () => {
  beforeEach(() => disk.clear());

  it(`menyimpan paling banyak ${MAX_T3_LINKS} link, yang tertua dibuang`, async () => {
    const links = Array.from({ length: MAX_T3_LINKS }, (_, i) => ({
      session_id: `s${i}`,
      thread_id: tid(i),
      linked_at: "2026-12-01T00:00:00.000Z",
    }));
    disk.set(T3_LINKS_PATH, JSON.stringify({ version: 1, links }));

    await addLink("baru", tid(99_999));
    const saved = JSON.parse(disk.get(T3_LINKS_PATH)!) as { links: { session_id: string }[] };
    expect(saved.links).toHaveLength(MAX_T3_LINKS);
    expect(saved.links[0].session_id).toBe("s1");
    expect(saved.links.at(-1)!.session_id).toBe("baru");
  });

  it("pasangan yang sama tetap idempoten (tidak menambah entri)", async () => {
    await addLink("s", tid(1));
    await addLink("s", tid(1), "judul");
    const saved = JSON.parse(disk.get(T3_LINKS_PATH)!) as { links: unknown[] };
    expect(saved.links).toHaveLength(1);
  });
});
