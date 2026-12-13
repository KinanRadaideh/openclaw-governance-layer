// The Chat page's attachments, judged by the rule the governance page's own uploads follow
// (OWASP Secure Coding Practices FM-3; T47-OWASP row 5.1 on the VPS, 2026-12-13).
//
// The governance page's Talk uploads through `storeAttachment`, which refuses an executable or
// unrecognised binary before anything is written. The Chat page sends its files inside the chat
// request itself (`attachments[].content`, base64 or a data URL), which reaches the host's own
// media inbox and never passes that store: a Windows program attached there was accepted, and the
// agent read it from its inbox. The Chat gate now refuses such a request with the same sentence,
// judging the bytes as the store does, never the name or the declared type.
import {
  ACCEPTED_ATTACHMENT_TYPES,
  AttachmentTypeRefusedError,
  sniffMimeType,
} from "./attachment-store.js";

/** The bytes of one Chat attachment, and the type its data URL declares, if it has one. */
export function chatAttachmentBytes(
  item: unknown,
): { bytes: Buffer; mimeFromUrl?: string } | undefined {
  if (!item || typeof item !== "object") {
    return undefined;
  }
  const content = (item as { content?: unknown }).content;
  if (typeof content === "string") {
    const dataUrl = /^data:([^;,]*)(?:;[^,]*)?,/.exec(content);
    const bytes = Buffer.from(dataUrl ? content.slice(dataUrl[0].length) : content, "base64");
    return { bytes, ...(dataUrl?.[1] ? { mimeFromUrl: dataUrl[1] } : {}) };
  }
  if (ArrayBuffer.isView(content)) {
    return { bytes: Buffer.from(content.buffer, content.byteOffset, content.byteLength) };
  }
  return undefined;
}

/** The refusal for the first attachment of a Chat request the type rule refuses, if any. */
export function chatAttachmentTypeRefusal(params: unknown): string | undefined {
  const list =
    params && typeof params === "object" && !Array.isArray(params)
      ? (params as { attachments?: unknown }).attachments
      : undefined;
  if (!Array.isArray(list)) {
    return undefined;
  }
  for (const item of list) {
    const decoded = chatAttachmentBytes(item);
    if (!decoded) {
      continue;
    }
    const sniffed = sniffMimeType(decoded.bytes);
    if (!ACCEPTED_ATTACHMENT_TYPES.has(sniffed)) {
      return new AttachmentTypeRefusedError(sniffed).message;
    }
  }
  return undefined;
}
