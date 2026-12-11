import { describe, expect, it } from "vitest";
import {
  OFFLINE_QUEUE_MAX,
  editOffline,
  enqueueOffline,
  loadOfflineQueue,
  removeOffline,
  saveOfflineQueue,
} from "@/lib/offline-queue";

function memoryStore() {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  };
}

describe("offline queue", () => {
  it("enqueue trims, ignores empty and caps", () => {
    let q = enqueueOffline([], "  halo ", 1);
    expect(q).toMatchObject([{ text: "halo", at: 1 }]);
    expect(enqueueOffline(q, "   ")).toBe(q);
    for (let i = 0; i < OFFLINE_QUEUE_MAX + 5; i += 1) q = enqueueOffline(q, `m${i}`);
    expect(q).toHaveLength(OFFLINE_QUEUE_MAX);
  });
  it("edit to empty removes; remove by id", () => {
    const q = enqueueOffline(enqueueOffline([], "a"), "b");
    expect(editOffline(q, q[0].id, " x ")[0].text).toBe("x");
    expect(editOffline(q, q[0].id, "  ")).toHaveLength(1);
    expect(removeOffline(q, q[1].id).map((i) => i.text)).toEqual(["a"]);
  });
  it("round-trips per session and clears key when empty", () => {
    const store = memoryStore();
    const q = enqueueOffline([], "a");
    saveOfflineQueue("s1", q, store);
    expect(loadOfflineQueue("s1", store)).toEqual(q);
    expect(loadOfflineQueue("s2", store)).toEqual([]);
    saveOfflineQueue("s1", [], store);
    expect(store.map.size).toBe(0);
  });
  it("survives corrupt storage", () => {
    const store = memoryStore();
    store.setItem("hc:offline-queue:s", "{nope");
    expect(loadOfflineQueue("s", store)).toEqual([]);
    store.setItem("hc:offline-queue:s", JSON.stringify([{ id: 1 }, { id: "a", text: "t", at: 2 }]));
    expect(loadOfflineQueue("s", store)).toEqual([{ id: "a", text: "t", at: 2 }]);
  });
});
