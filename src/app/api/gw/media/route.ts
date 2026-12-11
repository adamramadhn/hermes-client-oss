import { readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { NextRequest, NextResponse } from "next/server";

/**
 * GET /api/gw/media?ref=<sha256>/<file> — serve an image the gateway retained
 * for a committed prompt (its native-inputs store). Only `<64 hex>/<name>.<img>`
 * refs are accepted and the resolved path must stay inside the store root.
 */
const ROOT = process.env.HERMES_MEDIA_ROOT || "/root/.hermes/cache/documents/native-inputs";
const REF = /^[0-9a-f]{64}\/[\w.-]{1,128}\.(png|jpe?g|gif|webp)$/i;
const TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
};

export async function GET(request: NextRequest) {
  const ref = request.nextUrl.searchParams.get("ref") ?? "";
  const match = REF.exec(ref);
  if (!match) return new NextResponse(null, { status: 400 });
  try {
    const root = await realpath(ROOT);
    const file = await realpath(path.join(root, ref));
    if (!file.startsWith(root + path.sep)) return new NextResponse(null, { status: 404 });
    const bytes = await readFile(file);
    return new NextResponse(new Uint8Array(bytes), {
      headers: {
        "Content-Type": TYPES[match[1].toLowerCase()],
        // Content-addressed: the sha256 directory never changes its bytes.
        "Cache-Control": "private, max-age=31536000, immutable",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch {
    return new NextResponse(null, { status: 404 });
  }
}

export const dynamic = "force-dynamic";
