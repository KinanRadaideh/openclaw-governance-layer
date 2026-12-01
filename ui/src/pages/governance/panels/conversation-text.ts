// What goes inside a conversation's text boxes (QA of 2026-10-19).
//
// Each box is `white-space: pre-wrap`, so every character between its tags is drawn,
// a template's own line break and indent included. The formatter (oxfmt, which the
// pre-commit hook runs) moves a long expression inside an element onto lines of its
// own, and that is how every message came to open with a blank line and twenty
// spaces: the fix written by hand inside the template was undone by the next format.
// Building the content here keeps each box one short line the formatter leaves alone:
//
//     <div style="white-space:pre-wrap">${turnText(turn)}</div>
import { html, nothing, type TemplateResult } from "lit";
import { unsafeHTML } from "lit/directives/unsafe-html.js";
import { toSanitizedMarkdownHtml, toStreamingMarkdownHtml } from "../../../components/markdown.ts";
import { t } from "../../../i18n/index.ts";
import type { GovernanceConversationTurn } from "../api.ts";
import { formatTurnTime } from "./format.ts";

/**
 * An agent's words as the agent wrote them: Markdown, drawn the way OpenClaw's own Chat page
 * draws it (T47 2.2.10, 6.1: "**Zebra Quill**" showed its asterisks).
 *
 * Through the Chat page's renderer, which sanitises with DOMPurify, so HTML or a script in a
 * reply is shown as text or removed, never run. The class sets normal spacing inside, because
 * the conversation box is pre-wrap and would otherwise draw every line break between the
 * rendered blocks; the HTML is trimmed and each template kept to one line for the same reason
 * (the formatter's line breaks, see the top of this file). A person's own message stays plain
 * text, shown as they typed it.
 */
function agentMarkdown(body: string, streaming = false): TemplateResult {
  const rendered = (
    streaming ? toStreamingMarkdownHtml(body) : toSanitizedMarkdownHtml(body)
  ).trim();
  return html`<div class="governance-reply-markdown">${unsafeHTML(rendered)}</div>`;
}

/** A finished turn's text, or the words that stand in for it. */
export function turnText(turn: GovernanceConversationTurn): TemplateResult | string {
  const body = turn.role === "agent" && turn.body ? agentMarkdown(turn.body) : turn.body;
  if (turn.error) {
    const reason = html`<em>${t("governance.conversation.failed")}: ${turn.error}</em>`;
    // A stopped run keeps what it had written (finding 460 stores it); the reason follows
    // it. Only the reason was shown, so a cancelled story vanished from the page (T47 6c.6).
    // The reason is its own block after the rendered reply (`governance.css`).
    if (!turn.body) {
      return reason;
    }
    return html`<div class="governance-turn-ended">
      ${body}
      <div>${reason}</div>
    </div>`;
  }
  if (turn.body) {
    return body;
  }
  // **An agent turn with no text used to render as a blank line.** Empty is a real
  // outcome and the runner says so in its own comment: it is what happens when every
  // tool call the agent tried was refused. The panel drew nothing at all, so the one
  // case this layer exists to produce looked like the page had broken. Said in words,
  // muted by colour: `opacity` put the turn times beside it under 4.5:1 (finding 443).
  const empty = t("governance.conversation.emptyReply");
  return html`<em style="color:var(--muted)">${empty}</em>`;
}

/** The reply as it streams in, or a placeholder until its first words arrive. */
export function streamText(stream: string | undefined): TemplateResult | string {
  return stream
    ? agentMarkdown(stream, true)
    : html`<em>${t("governance.conversation.thinking")}</em>`;
}

/**
 * The message being answered, as a turn: "You", its time as the turns above it have
 * (T47 3.2, 2026-11-28: it read "You" alone until the reply arrived), then the text.
 */
export function sentTurn(message: string, sentAt?: string): TemplateResult {
  const time = sentAt
    ? html`<span style="color:var(--muted)"> · ${formatTurnTime(sentAt)}</span>`
    : nothing;
  return html`<div>
    <strong>${t("governance.conversation.you")}</strong>${time}
    <div style="white-space:pre-wrap">${message}</div>
  </div>`;
}
