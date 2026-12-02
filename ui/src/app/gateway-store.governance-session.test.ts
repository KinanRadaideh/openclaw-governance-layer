// @vitest-environment node
// T47 6k.3 (2026-12-02): signing in to Governance did not reach the Chat page or Ask OpenClaw
// until the page was reloaded, because the Gateway reads the governance cookie when the socket
// opens. A sign-in or sign-out now starts a fresh client on the same Gateway.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GatewayBrowserClient, GatewayBrowserClientOptions } from "../api/gateway.ts";
import { announceGovernanceSessionChanged } from "../lib/governance-session-signal.ts";
import { createStorageMock } from "../test-helpers/storage.ts";
import { createApplicationGateway } from "./gateway-store.ts";
import { loadSettings } from "./settings.ts";

vi.mock("../build-info.ts", () => ({
  CONTROL_UI_BUILD_INFO: {
    version: "2026.7.19",
    commit: null,
    commitAt: null,
    builtAt: null,
    branch: null,
    dirty: null,
    release: false,
    buildId: "test",
  },
}));

class FakeGatewayClient {
  started = 0;
  stopped = 0;
  readonly instanceId: string;

  constructor(readonly opts: GatewayBrowserClientOptions) {
    this.instanceId = opts.instanceId ?? "";
  }

  start() {
    this.started += 1;
  }

  stop() {
    this.stopped += 1;
  }

  request = vi.fn(() => Promise.reject(new Error("unexpected gateway request")));

  addEventListener() {
    return () => {};
  }
}

function createStore() {
  const clients: FakeGatewayClient[] = [];
  const gateway = createApplicationGateway(loadSettings(), "", "", (opts) => {
    const client = new FakeGatewayClient(opts);
    clients.push(client);
    return client as unknown as GatewayBrowserClient;
  });
  return { gateway, clients };
}

describe("a Governance sign-in or sign-out reopens the Gateway connection", () => {
  beforeEach(() => {
    vi.stubGlobal("localStorage", createStorageMock());
    vi.stubGlobal("sessionStorage", createStorageMock());
    vi.stubGlobal("navigator", { language: "en-US" } as Navigator);
    vi.stubGlobal("location", {
      protocol: "http:",
      host: "127.0.0.1:18789",
      hostname: "127.0.0.1",
      origin: "http://127.0.0.1:18789",
      pathname: "/",
    } as Location);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("replaces the running client with a fresh one on the same Gateway, keeping the shell", () => {
    const { gateway, clients } = createStore();
    gateway.start();
    const [first] = clients;
    if (!first) {
      throw new Error("expected a client");
    }
    first.opts.onHello?.({
      type: "hello-ok",
      protocol: 1,
      auth: { role: "operator", scopes: [] },
    });
    expect(gateway.snapshot.phase).toBe("connected");

    announceGovernanceSessionChanged();

    expect(clients).toHaveLength(2);
    const second = clients[1];
    expect(first.stopped).toBe(1);
    expect(second?.started).toBe(1);
    expect(second?.opts.url).toBe(first.opts.url);
    expect(gateway.snapshot.phase).toBe("reconnecting");
    gateway.stop();
  });

  it("does nothing while the gateway is stopped, and nothing after it stops", () => {
    const { gateway, clients } = createStore();
    announceGovernanceSessionChanged();
    expect(clients).toHaveLength(0);

    gateway.start();
    gateway.stop();
    announceGovernanceSessionChanged();
    expect(clients).toHaveLength(1);
  });

  it("starts the watch once however often the gateway connects", () => {
    const { gateway, clients } = createStore();
    gateway.start();
    gateway.connect();
    announceGovernanceSessionChanged();
    expect(clients).toHaveLength(3);
    gateway.stop();
  });

  it("does not reconnect when nothing was announced", () => {
    const { gateway, clients } = createStore();
    gateway.start();
    expect(clients).toHaveLength(1);
    gateway.stop();
  });
});
