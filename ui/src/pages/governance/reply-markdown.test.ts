/* @vitest-environment jsdom */

// T47 2.2.10 and 6.1: the dashboard showed an agent's Markdown with its asterisks
// ("**Zebra Quill**"). An agent's reply is now drawn as OpenClaw's own Chat page draws it,
// through the same sanitising renderer; a person's own message stays as they typed it.
import { html, render } from "lit";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { i18n } from "../../i18n/index.ts";
import { enGovernance } from "../../i18n/locales/en-governance.ts";
import { streamText, turnText } from "./panels/conversation-text.ts";

type Turn = Parameters<typeof turnText>[0];

beforeEach(() => {
  i18n.registerLocaleStrings("en", enGovernance);
});

afterEach(() => {
  document.body.replaceChildren();
});

function mount(content: unknown): HTMLElement {
  const host = document.createElement("div");
  document.body.replaceChildren(host);
  render(html`<div style="white-space:pre-wrap">${content}</div>`, host);
  return host;
}

const agent = (body: string, error?: string): Turn =>
  ({ id: "t", role: "agent", body, at: "2026-12-01T10:00:00.000Z", runId: "r", error }) as Turn;

describe("an agent's reply", () => {
  it("draws bold, lists and code instead of showing the marks", () => {
    const host = mount(turnText(agent("I am **Zebra Quill**.\n\n- one\n- two\n\nRun `ls`.")));
    expect(host.querySelector("strong")?.textContent).toBe("Zebra Quill");
    expect(host.querySelectorAll("li")).toHaveLength(2);
    expect(host.querySelector("code")?.textContent).toBe("ls");
    expect(host.textContent).not.toContain("**");
  });

  it("draws Markdown while it streams, too", () => {
    const host = mount(streamText("Hello **there**"));
    expect(host.querySelector("strong")?.textContent).toBe("there");
  });

  it("never runs HTML or a script the reply contains", () => {
    const host = mount(
      turnText(
        agent(
          'Look <img src=x onerror="window.pwnedByReply=1"> <script>window.pwnedByReply=1</script>',
        ),
      ),
    );
    expect(host.querySelector("script")).toBeNull();
    expect(host.querySelector("img")?.getAttribute("onerror") ?? null).toBeNull();
    expect((window as { pwnedByReply?: number }).pwnedByReply).toBeUndefined();
  });

  it("keeps a stopped reply's text above the reason it ended (6c.6)", () => {
    const text = mount(turnText(agent("Chapter **One**", "The prompt was cancelled."))).textContent;
    expect(text).toContain("Chapter One");
    expect(text?.indexOf("Chapter One")).toBeLessThan(text?.indexOf("did not complete") ?? -1);
  });
});

describe("a person's own message", () => {
  it("stays exactly as they typed it, marks included", () => {
    const turn = { ...agent("Use **bold** here"), role: "user" } as Turn;
    const host = mount(turnText(turn));
    expect(host.textContent).toContain("Use **bold** here");
    expect(host.querySelector("strong")).toBeNull();
  });
});
