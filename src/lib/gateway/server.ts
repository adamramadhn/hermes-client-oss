/**
 * SERVER-ONLY gateway client for the Hermes gateway
 * (default http://127.0.0.1:51763).
 *
 * - REST helpers inject the credential from env (GATEWAY_TOKEN) — never
 *   hardcoded, never logged. Both accepted header shapes are sent:
 *   `X-Hermes-Session-Token` (session-token mode) and
 *   `Authorization: Bearer` (token routes / legacy).
 * - Port-discovery fallback: when the configured gateway URL refuses
 *   connections, the dashboard port is discovered from the hermes-gateway
 *   systemd unit's listening socket (`ss -tlnp` filtered by MainPID) and
 *   cached — the app survives gateway restarts that change the port.
 * - GatewayConnectionManager holds ONE JSON-RPC WebSocket to /api/ws and
 *   relays `event` notifications to SSE subscribers. Reconnects with
 *   exponential backoff; `?token=` first, `?ticket=` (minted via authed
 *   POST /api/auth/ws-ticket) as fallback.
 *
 * The browser never talks to the gateway directly — only to /api/gw/* here.
 */
export * from "@/lib/gateway/http";
export * from "@/lib/gateway/manager";
export * from "@/lib/gateway/mutate";
