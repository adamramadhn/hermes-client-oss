import type { Metadata } from "next";

import { LedgerView } from "@/components/ledger/ledger-view";

export const metadata: Metadata = { title: "Ledger · Hermes" };

/** /ledger — layar Cairn: keputusan, pending, antrean PR. */
export default function LedgerPage() {
  return <LedgerView />;
}
