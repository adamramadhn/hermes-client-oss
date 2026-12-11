import { describe, expect, it } from "vitest";

import { T3_DEFAULT_DB, T3_FALLBACK_BIN, t3StatusConfig } from "@/lib/t3/status-config";

describe("t3StatusConfig (T5)", () => {
  it("bawaan = perilaku unit root lama", () => {
    expect(t3StatusConfig({})).toEqual({ enabled: true, bins: ["t3", T3_FALLBACK_BIN], db: T3_DEFAULT_DB });
  });
  it("T3_STATUS=off (unit non-root) → nonaktif", () => {
    expect(t3StatusConfig({ T3_STATUS: "off" })).toEqual({ enabled: false });
    expect(t3StatusConfig({ T3_STATUS: " OFF " })).toEqual({ enabled: false });
  });
  it("T3_BIN/T3_STATE_DB absolut menimpa; tidak sah → nonaktif, bukan kembali ke bawaan root", () => {
    expect(t3StatusConfig({ T3_BIN: "/usr/local/bin/t3", T3_STATE_DB: "/srv/t3.sqlite" })).toEqual({
      enabled: true,
      bins: ["/usr/local/bin/t3"],
      db: "/srv/t3.sqlite",
    });
    expect(t3StatusConfig({ T3_BIN: "t3" })).toEqual({ enabled: false });
    expect(t3StatusConfig({ T3_STATE_DB: "relatif.sqlite" })).toEqual({ enabled: false });
  });
});
