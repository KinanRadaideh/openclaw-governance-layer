// Where the gate treats an outbound message differently from other governed calls
// (decision 11, Kinan 2026-12-17). Kept out of `policy-engine.ts`, which sits at the code-line
// limit; the resources themselves are `outbound-messaging.ts`'s.
import { type AppendLedgerEntryInput, appendLedgerEntry } from "./audit-ledger.js";
import {
  attachedFilePath,
  attachedWebAddress,
  attachmentBase,
  attachmentSlots,
  inHostMediaStore,
} from "./outbound-attachments.js";
import {
  type GateCaller,
  OUTBOUND_SECRET_BLOCK_REASON,
  OUTBOUND_SECRET_RULE_ID,
  redactLedgerText,
} from "./outbound-messaging.js";
import { resolveGovernedPath } from "./path-normalize.js";
import type { GovernancePolicyDecision, PartJudgement } from "./policy-engine.js";
import {
  extractNetworkUrl,
  followOnNetworkSpec,
  type GovernedToolSpec,
  WORKING_FOLDER_SPEC,
} from "./resource-extraction.js";
import { maskUrlForRecord } from "./url-rules.js";

type Call = { toolName: string; params: Record<string, unknown> };
type GateContext = { agentId?: string; sessionKey?: string; cwd?: string };
/** The gate itself, passed in rather than imported: `policy-engine.ts` imports this file. */
type Gate<C extends GateContext> = (
  event: Call,
  ctx: C,
  part: PartJudgement,
) => Promise<GovernancePolicyDecision>;

/** The ledger rule id of a message refused because of a file it attaches (M11). */
export const ATTACHMENT_REFUSED_RULE_ID = "attachment-refused";
/** The ledger rule id of a file from the host's own media folders, no denial matching it. */
export const HOST_MEDIA_RULE_ID = "host-media-store";
/** The ledger rule id of a web address a message attaches, no denial matching it (M13). */
export const ATTACHED_ADDRESS_RULE_ID = "attachment-address";

/**
 * What the gate does with a message before its recipients are judged (decision 11): refuse it
 * when its text carries a credential, then judge each file it attaches as a read. Returns a
 * refusal, or the call's parameters with each attached file replaced by the canonical path the
 * gate judged, for the gate to hand on; undefined for any other tool, or a message with no file.
 */
export async function judgeOutboundMessage<C extends GateContext>(call: {
  groupId: string;
  spec: GovernedToolSpec;
  event: Call;
  ctx: C;
  caller: GateCaller;
  callFields: Partial<AppendLedgerEntryInput>;
  gate: Gate<C>;
}): Promise<
  { block: true; blockReason: string } | { params: Record<string, unknown> } | undefined
> {
  const { groupId, spec, event, ctx, caller, callFields, gate } = call;
  const refusal = await refuseOutboundSecret(groupId, spec, event, ctx.cwd, caller, callFields);
  if (refusal || !spec.attachesFiles) {
    return refusal;
  }
  return judgeAttachedFiles(groupId, spec, event, ctx, caller, callFields, gate);
}

/**
 * Each file a message attaches, judged as a read of that file (M11), through the gate the way the
 * folder a command runs in is (T86 D2-A): denials first, in monitor too; then the path rules,
 * where a miss **refuses** the message rather than asking, because one call carries one question
 * and that question is about the recipient. A file in the host's own media folders (what it
 * generated or received: an image the agent just made) is judged by denials only (the T7 and T94
 * precedent for what the host itself produced), so sending it still works, and is recorded.
 *
 * The file is resolved once, the way the host resolves it (`outbound-attachments.ts`), and the
 * canonical path, links followed, is both what the rules are matched against and what the host
 * is handed, so the two cannot name different files. When a file is refused, the message is
 * recorded as well, against each recipient, so the record says what the agent tried to send.
 */
async function judgeAttachedFiles<C extends GateContext>(
  groupId: string,
  spec: GovernedToolSpec,
  event: Call,
  ctx: C,
  caller: GateCaller,
  callFields: Partial<AppendLedgerEntryInput>,
  gate: Gate<C>,
): Promise<{ block: true; blockReason: string } | { params: Record<string, unknown> } | undefined> {
  const { params, slots } = attachmentSlots(event.params);
  const base = attachmentBase(ctx.cwd, caller.agentId);
  // Judged from the folder the file was read from, so "inside the workspace" means the same
  // folder to the rules as to the host (`/tools/invoke` gives the gate no `cwd`).
  const fileCtx = { ...ctx, cwd: base };
  let refused: { block: true; blockReason: string } | undefined;
  const judged = new Map<string, Awaited<ReturnType<typeof resolveGovernedPath>>>();
  const addresses = new Set<string>();
  for (const slot of slots) {
    const file = attachedFilePath(slot.value, base);
    if (file === undefined) {
      const url = attachedWebAddress(slot.value);
      if (url !== undefined && !addresses.has(url)) {
        addresses.add(url);
        const call = { groupId, event, ctx: fileCtx, caller, callFields, gate };
        refused ??= await judgeAttachedAddress(call, url);
      }
      continue;
    }
    const known = judged.get(file);
    const resolution = known ?? (await resolveGovernedPath(file, base));
    slot.set(resolution.absolute);
    if (known) {
      continue;
    }
    judged.set(file, resolution);
    const hostMedia = inHostMediaStore(resolution.absolute);
    const decision = await gate(
      { toolName: event.toolName, params: { path: resolution.absolute } },
      fileCtx,
      {
        spec: WORKING_FOLDER_SPEC,
        denialsOnly: hostMedia || undefined,
        refuseOnMiss: (attached) =>
          `governance: the file "${attached}" attached to this message is not covered by a path ` +
          "rule that allows reading it (default-deny), so the message was not sent. Attach a file " +
          "from the agent's own folder, or ask an Administrator for a path rule that allows " +
          "reading that file.",
      },
    );
    if (decision && "block" in decision) {
      refused ??= decision;
    } else if (hostMedia) {
      // A judgement by denials only records nothing when none matches; the file sent is recorded.
      await appendLedgerEntry(groupId, {
        ...callFields,
        agentId: caller.agentId,
        sessionKey: caller.sessionKey,
        toolName: event.toolName,
        resourceKind: "path",
        resource: resolution.resource,
        ruleId: HOST_MEDIA_RULE_ID,
        decision: "allow",
      });
    }
  }
  if (refused) {
    for (const resource of await spec.extract(event, ctx.cwd, undefined, caller)) {
      await appendLedgerEntry(groupId, {
        ...callFields,
        agentId: caller.agentId,
        sessionKey: caller.sessionKey,
        toolName: event.toolName,
        resourceKind: spec.resourceKind,
        resource,
        ruleId: ATTACHMENT_REFUSED_RULE_ID,
        decision: "deny",
      });
    }
    return refused;
  }
  return judged.size > 0 ? { params } : undefined;
}

/**
 * A web address a message attaches (M13, Kinan 2026-12-17): the Gateway fetches it, or the chat
 * platform does, so the address is reached on the agent's behalf. Judged as a network access by
 * **denials only**, as T94 judges a page's own requests: the core metadata-address denial and
 * any host or `url` denial an Administrator wrote refuse the message; anything else goes, so an
 * ordinary image link keeps working. Recorded either way (the denial by the gate; an allowed
 * address here, `attachment-address`, with its masked address), since the agent named it.
 */
async function judgeAttachedAddress<C extends GateContext>(
  call: {
    groupId: string;
    event: Call;
    ctx: C;
    caller: GateCaller;
    callFields: Partial<AppendLedgerEntryInput>;
    gate: Gate<C>;
  },
  url: string,
): Promise<{ block: true; blockReason: string } | undefined> {
  const { groupId, event, ctx, caller, callFields, gate } = call;
  const spec = followOnNetworkSpec(url);
  const decision = await gate({ toolName: event.toolName, params: { url } }, ctx, {
    spec,
    denialsOnly: true,
    refuseOnMiss: (host) => `governance: network "${host}" attached to this message is refused.`,
  });
  if (decision && "block" in decision) {
    return decision;
  }
  const canonical = extractNetworkUrl(url);
  for (const resource of await spec.extract({ toolName: event.toolName, params: { url } })) {
    await appendLedgerEntry(groupId, {
      ...callFields,
      agentId: caller.agentId,
      sessionKey: caller.sessionKey,
      toolName: event.toolName,
      resourceKind: "network",
      resource,
      ...(canonical ? { url: maskUrlForRecord(canonical) } : {}),
      ruleId: ATTACHED_ADDRESS_RULE_ID,
      decision: "allow",
    });
  }
  return undefined;
}

/**
 * A message carrying a credential, refused before any rule is consulted, as a core denial is,
 * and in monitor too: no rule or approval may send a password, key or token out. Recorded as a
 * `deny` against the recipient it was for; the text is never quoted back. Undefined when the
 * call is not a message, or carries none.
 */
export async function refuseOutboundSecret(
  groupId: string,
  spec: GovernedToolSpec,
  event: Call,
  cwd: string | undefined,
  caller: GateCaller,
  callFields: Partial<AppendLedgerEntryInput>,
): Promise<{ block: true; blockReason: string } | undefined> {
  if (!spec.carriesSecret?.(event)) {
    return undefined;
  }
  const [resource = "*"] = await spec.extract(event, cwd, undefined, caller);
  await appendLedgerEntry(groupId, {
    ...callFields,
    agentId: caller.agentId,
    sessionKey: caller.sessionKey,
    toolName: event.toolName,
    resourceKind: spec.resourceKind,
    resource,
    ruleId: OUTBOUND_SECRET_RULE_ID,
    decision: "deny",
  });
  return { block: true, blockReason: OUTBOUND_SECRET_BLOCK_REASON };
}

/**
 * What the person asked to approve reads. For a message: the question, then every other
 * unlisted recipient the call would reach (one answer approves the whole call), then every file
 * it attaches, as the gate bound it (the file that would be sent; seen missing live, M11), then
 * the text, redacted and cut. Any other tool's question is returned as it was.
 */
export function escalationText(
  spec: GovernedToolSpec,
  event: Call,
  question: string,
  misses: readonly string[],
): { title: string; text: string } {
  if (!spec.preview) {
    return { title: `Governance: unlisted ${spec.resourceKind}`, text: question };
  }
  const others = misses.length > 1 ? `Also to: ${misses.slice(1).join(", ")}` : "";
  const files = spec.attachesFiles ? attachmentSlots(event.params).slots.map((s) => s.value) : [];
  const attached = files.length > 0 ? redactLedgerText(`Attached: ${files.join(", ")}`) : "";
  return {
    title: "Governance: message to an unlisted recipient",
    text: [question, others, attached, spec.preview(event)].filter(Boolean).join("\n"),
  };
}
