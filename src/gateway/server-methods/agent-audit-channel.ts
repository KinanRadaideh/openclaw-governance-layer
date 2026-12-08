// The surface a Gateway `agent` run's prompt is recorded under in the governance ledger.
//
// T47 finding M (2026-12-08): `openclaw agent --message "say hello"` on the VPS was recorded as
// "prompt via webchat (no governance account): say hello", as if typed on OpenClaw's Chat page.
// A command-line run with no delivery target runs on the internal channel, whose name is
// `webchat` (`originMessageChannel`, `agent-delivery-phase.ts`), and the ledger copied that name.
// The run's routing is left as it is; only the name written in the ledger changes.
import { INTERNAL_MESSAGE_CHANNEL, isGatewayCliClient } from "../../utils/message-channel.js";
import type { GatewayRequestHandlerOptions } from "./types.js";

/**
 * "cli" for a command-line client's run on the internal channel ("acp" for the ACP bridge, which
 * connects as a command-line client); undefined, so the run's own channel is recorded, otherwise.
 */
export function auditChannelForAgentRun(
  client: GatewayRequestHandlerOptions["client"],
  originMessageChannel: string | undefined,
): string | undefined {
  const info = client?.connect?.client;
  if (originMessageChannel !== INTERNAL_MESSAGE_CHANNEL || !isGatewayCliClient(info)) {
    return undefined;
  }
  return info?.displayName === "ACP" ? "acp" : "cli";
}
