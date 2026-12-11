import type { NextConfig } from "next";

import { BATAS_BODY_MIDDLEWARE_MB } from "./src/lib/access/body-middleware";

const nextConfig: NextConfig = {
  experimental: {
    // src/middleware.ts (MG) membuat Next menyalin body setiap POST untuk
    // middleware; di atas batas ini (bawaan 10 MB) body yang sampai ke handler
    // TERPOTONG. Upload terbesar: /api/gw/attach ≤ 25 MB (+ overhead multipart),
    // transcribe ≤ 20 MB. Batas aplikasi per rute tetap berlaku. Middleware
    // menolak 413 body di atas batas yang sama (src/lib/access/body-middleware.ts).
    middlewareClientMaxBodySize: `${BATAS_BODY_MIDDLEWARE_MB}mb`,
  },
};

export default nextConfig;
