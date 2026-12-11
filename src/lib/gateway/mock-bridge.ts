/**
 * Bridge from the M1/M2 static mock data to the gateway UI types. Lets the
 * sessions hooks fall back to the approved mock without touching mock.ts
 * (which stays the offline-mode source of truth).
 */
import { sessions } from "@/lib/mock";
import type { PwaSession } from "@/lib/gateway/types";

export const mockSessions: PwaSession[] = sessions;
