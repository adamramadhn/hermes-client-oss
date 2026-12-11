import type { Metadata } from "next";

import { SeneschalView } from "@/components/seneschal/seneschal-view";

export const metadata: Metadata = { title: "Seneschal · Hermes" };

/** /seneschal — status, tugas, dan kendali daemon Seneschal (M6 minimal). Approval tetap di /ledger. */
export default function SeneschalPage() {
  return <SeneschalView />;
}
