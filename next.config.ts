import type { NextConfig } from "next";

import { BATAS_BODY_MIDDLEWARE_MB } from "./src/lib/access/body-middleware";

const nextConfig: NextConfig = {
  experimental: {
    // Opt-in untuk lingkungan tanpa loopback TCP (sandbox/firewall): bila build Turbopack gagal
    // "Node.js worker processes could not connect to Turbopack" (PostCSS), jalankan dengan
    // HC_TURBOPACK_WORKER_THREADS=1. Bawaan (tanpa env) tidak berubah: host produksi memakai child process.
    ...(process.env.HC_TURBOPACK_WORKER_THREADS === "1" ? { turbopackPluginRuntimeStrategy: "workerThreads" as const } : {}),
    // src/middleware.ts (MG) membuat Next menyalin body setiap POST untuk
    // middleware; di atas batas ini (bawaan 10 MB) body yang sampai ke handler
    // TERPOTONG. Upload terbesar: /api/gw/attach ≤ 25 MB (+ overhead multipart),
    // transcribe ≤ 20 MB. Batas aplikasi per rute tetap berlaku. Middleware
    // menolak 413 body di atas batas yang sama (src/lib/access/body-middleware.ts).
    proxyClientMaxBodySize: `${BATAS_BODY_MIDDLEWARE_MB}mb`,
  },
};

export default nextConfig;
