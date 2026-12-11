// Server Next palsu untuk uji deploy-swap. Seperti `next start`, daftar file statis
// dibaca SEKALI saat start: proses lama tidak melayani manifest BUILD_ID baru walau
// .next di disk sudah ditukar.  node fake-next.mjs <live-dir> <port>
// HC_TEST_FAKE_DYNAMIC=1: manifest dibaca dari disk per request (proses LAMA ikut "melayani"
// manifest build baru) — untuk membuktikan manifest 200 saja bukan bukti restart.
import { createServer } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const [live, port] = process.argv.slice(2);

// Jangan pernah bocor: keluar bila proses pemilik (worker vitest, HC_TEST_OWNER_PID) tidak ada lagi
// (vitest dihentikan/SIGKILL sebelum afterEach), dan setelah batas umur (HC_TEST_SERVER_TTL_MS, bawaan
// 30 menit) apa pun yang terjadi.
const owner = Number(process.env.HC_TEST_OWNER_PID || 0);
if (owner > 0) {
  setInterval(() => {
    try {
      process.kill(owner, 0);
    } catch {
      process.exit(0);
    }
  }, 1000).unref();
}
setTimeout(() => process.exit(0), Number(process.env.HC_TEST_SERVER_TTL_MS || 30 * 60_000)).unref();
const buildId = readFileSync(path.join(live, ".next", "BUILD_ID"), "utf8").trim();
const manifest = `/_next/static/${buildId}/_buildManifest.js`;
const hasManifest = existsSync(path.join(live, ".next", "static", buildId, "_buildManifest.js"));
createServer((req, res) => {
  if (req.url === "/api/gw/health") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, ledgerPush: "down" }));
  } else if (
    process.env.HC_TEST_FAKE_DYNAMIC === "1"
      ? /^\/_next\/static\/[A-Za-z0-9_-]+\/_buildManifest\.js$/.test(req.url ?? "") &&
        existsSync(path.join(live, ".next", (req.url ?? "").slice("/_next/".length)))
      : hasManifest && req.url === manifest
  ) {
    res.writeHead(200, { "content-type": "application/javascript" });
    res.end("self.__BUILD_MANIFEST={}");
  } else {
    res.writeHead(404);
    res.end();
  }
}).listen(Number(port), "127.0.0.1");
