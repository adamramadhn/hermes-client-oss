import { handleLedgerRequest } from "@/lib/ledger/handler";

/**
 * /api/ledger/* — proxy Cairn untuk layar /ledger. Wajib JWT Cloudflare
 * Access (bypass hanya di luar production), allowlist rute, token owner
 * hanya dari env server. Lihat docs/ledger.md.
 */
type Ctx = { params: Promise<{ path: string[] }> };

export async function GET(req: Request, { params }: Ctx) {
  return handleLedgerRequest(req, (await params).path);
}

export async function POST(req: Request, { params }: Ctx) {
  return handleLedgerRequest(req, (await params).path);
}

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
