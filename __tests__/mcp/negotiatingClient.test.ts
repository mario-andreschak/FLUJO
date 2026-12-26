/**
 * Tests for the negotiating MCP client (spec revision 2026-07-28).
 *
 * Covers its three seams:
 *  1. usesNegotiatingClient — every server except protected and websocket ones
 *     since #1449; negotiation falls back to the classic handshake per server.
 *  2. shouldRecreateClient — a change of the client must rebuild the connection (a v1 client
 *     can never be reused as a v2 client or vice versa), while a stable v2
 *     connection with an unchanged config must NOT be rebuilt (the restart-death-
 *     spiral guarantee extends to the v2 path).
 *  3. createNegotiatingClient / createNegotiatingTransport — the factories mark their products
 *     (__flujoNegotiating / __flujoKind) and stash the SAME raw config keys the v1 path
 *     stashes, so recreate detection works identically across generations.
 */

const loadItemMock = jest.fn();
jest.mock("@/utils/storage/backend", () => ({
  loadItem: (...a: unknown[]) => loadItemMock(...a),
  saveItem: jest.fn(),
}));

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { ListPromptsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { InMemoryTransport as V2InMemoryTransport } from "@modelcontextprotocol/client";
import { StdioClientTransport as V2StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import {
  createNewClient,
  createTransport,
  shouldRecreateClient,
  stdioConfigKey,
} from "@/backend/services/mcp/connection";
import {
  activateStdioOAuthMrtrController,
  usesNegotiatingClient,
  isNegotiatingClient,
  createNegotiatingClient,
  createNegotiatingTransport,
  getStdioOAuthMrtrController,
} from "@/backend/services/mcp/negotiatingClient";
import { listServerPrompts } from "@/backend/services/mcp/prompts";
import { listServerResources, listServerResourceTemplates } from "@/backend/services/mcp/resources";
import type { MCPServerConfig, MCPStdioConfig } from "@/shared/types/mcp";
import { installTrustedHostProfile } from './fixtures/trustedHostProfile';
import { fingerprintTrustedHostExecutable } from './fixtures/trustedHostFingerprint';
import { waitUntil } from '../helpers/waitFor';

let approvedHost: ReturnType<typeof installTrustedHostProfile>;
const stdio = (command = "node"): MCPStdioConfig => {
  const executable = command === 'node' ? approvedHost.config.command : approvedHost.alternateCommand;
  const config: MCPStdioConfig = { ...approvedHost.config, command: executable,
    trustedHost: { ...approvedHost.config.trustedHost!, entryPoint: executable,
      executableDigest: fingerprintTrustedHostExecutable(executable) } };
  approvedHost.approve(config);
  return config;
};

const streamable = (): MCPServerConfig =>
  ({
    name: "remote",
    transport: "streamable",
    serverUrl: "https://api.example.com/mcp",
    disabled: false,
  }) as unknown as MCPServerConfig;

/** Attach a transport as connect() would, so shouldRecreateClient sees it. */
function withTransport<T>(client: T, transport: unknown): T {
  (client as unknown as { _transport: unknown })._transport = transport;
  return client;
}

beforeEach(() => {
  loadItemMock.mockReset();
  approvedHost = installTrustedHostProfile({ name: 'srv' });
});
afterEach(() => approvedHost.restore());

describe("usesNegotiatingClient", () => {
  it("negotiates for every server except protected and websocket ones; old settings change nothing (#1449)", () => {
    loadItemMock.mockResolvedValue({ experimental: { mcpBetaProtocol: false } });
    expect(usesNegotiatingClient(stdio(), false)).toBe(true);
    expect(usesNegotiatingClient(streamable(), false)).toBe(true);
    expect(usesNegotiatingClient({ transport: "websocket" }, false)).toBe(false);
    expect(usesNegotiatingClient(stdio(), true)).toBe(false);
    expect(loadItemMock).not.toHaveBeenCalled();
  });
});

describe("shouldRecreateClient — another SDK generation", () => {
  it("rebuilds a classic client when the server is reached with the negotiating one", async () => {
    const config = stdio();
    const client = withTransport(
      createNewClient(config),
      await createTransport(config),
    );

    const result = shouldRecreateClient(client, config, true);

    expect(result.needsNewClient).toBe(true);
    expect(result.reason).toBe("This server is now reached with the negotiating MCP client");
  });

  it("rebuilds a negotiating client when the server is reached with the classic one", async () => {
    const config = stdio();
    const client = withTransport(
      createNegotiatingClient(config),
      await createNegotiatingTransport(config),
    );

    const result = shouldRecreateClient(client, config, false);

    expect(result.needsNewClient).toBe(true);
    expect(result.reason).toBe("This server is now reached with the classic MCP client");
  });

  it("does NOT treat the choice as a change for websocket configs (v1-only transport)", () => {
    const config = {
      name: "ws",
      transport: "websocket",
      websocketUrl: "ws://localhost:9999",
      disabled: false,
    } as unknown as MCPServerConfig;
    const client = createNewClient(config);
    // A fake websocket transport can't pass the v1 instanceof check, so only assert
    // the other generation is NOT what forces the rebuild here.
    const result = shouldRecreateClient(client, config, true);
    expect(result.reason).not.toBe("This server is now reached with the negotiating MCP client");
  });
});

describe("shouldRecreateClient — stable v2 connections", () => {
  it("does NOT rebuild a v2 stdio client for a byte-identical config", async () => {
    const config = stdio();
    const client = withTransport(
      createNegotiatingClient(config),
      await createNegotiatingTransport(config),
    );

    const result = shouldRecreateClient(client, stdio(), true);

    expect(result.needsNewClient).toBe(false);
  });

  it("rebuilds a v2 stdio client when the spawn parameters changed", async () => {
    const client = withTransport(
      createNegotiatingClient(stdio("node")),
      await createNegotiatingTransport(stdio("node")),
    );

    const result = shouldRecreateClient(client, stdio("deno"), true);

    expect(result.needsNewClient).toBe(true);
    expect(result.reason).toBe("Connection parameters changed");
  });

  it("does NOT rebuild a v2 streamable client for a byte-identical config", async () => {
    const config = streamable();
    const client = withTransport(
      createNegotiatingClient(config),
      await createNegotiatingTransport(config),
    );

    const result = shouldRecreateClient(client, streamable(), true);

    expect(result.needsNewClient).toBe(false);
  });

  it("rebuilds a v2 client when the transport type changed", async () => {
    const config = stdio();
    const client = withTransport(
      createNegotiatingClient(config),
      await createNegotiatingTransport(config),
    );

    const result = shouldRecreateClient(client, streamable(), true);

    expect(result.needsNewClient).toBe(true);
    expect(result.reason).toMatch(/transport type/i);
  });
});

describe("v2 factories", () => {
  it("delivers resource, Claude channel and MCP events notifications to the handlers it was built with", async () => {
    const seen: Array<[string, unknown]> = [];
    const methods = [
      "notifications/resources/updated",
      "notifications/claude/channel",
      "notifications/events/event",
    ];
    const handlers = Object.fromEntries(methods.map(method => [method, (params: unknown) => { seen.push([method, params]); }]));
    const client = createNegotiatingClient(stdio(), undefined, undefined, handlers);
    const server = new Server({ name: "srv", version: "1" }, { capabilities: { resources: { subscribe: true } } });
    const [clientSide, serverSide] = V2InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverSide), client.connect(clientSide as never)]);
    await server.notification({ method: "notifications/resources/updated", params: { uri: "file:///a" } });
    await server.notification({ method: "notifications/claude/channel", params: { content: "hi" } });
    await server.notification({ method: "notifications/events/event", params: { eventId: "e", name: "n" } });
    await waitUntil(() => seen.length >= methods.length, { waitingFor: "the three notifications" });
    expect(seen).toEqual([
      ["notifications/resources/updated", expect.objectContaining({ uri: "file:///a" })],
      ["notifications/claude/channel", expect.objectContaining({ content: "hi" })],
      ["notifications/events/event", expect.objectContaining({ eventId: "e" })],
    ]);
    await client.close();
  });

  it("asks an app only for what it says it has, and writes nothing about the rest", async () => {
    const client = createNegotiatingClient(stdio());
    const server = new Server({ name: "srv", version: "1" }, { capabilities: { prompts: {} } });
    server.setRequestHandler(ListPromptsRequestSchema, async () => ({ prompts: [{ name: "greet" }] }));
    const [clientSide, serverSide] = V2InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverSide), client.connect(clientSide as never)]);
    const written = jest.spyOn(console, "debug");
    const asked = jest.spyOn(client, "listResources");
    try {
      expect(await listServerResources(client, "srv")).toEqual({ resources: [] });
      expect(await listServerResourceTemplates(client, "srv")).toEqual({ resourceTemplates: [] });
      expect(await listServerPrompts(client, "srv")).toEqual({ prompts: [{ name: "greet" }] });
      expect(asked).not.toHaveBeenCalled();
      expect(written.mock.calls.flat().join(" ")).not.toContain("does not advertise");
    } finally {
      written.mockRestore();
      await client.close();
    }
  });

  it("marks v2 clients and leaves v1 clients unmarked", () => {
    expect(isNegotiatingClient(createNegotiatingClient(stdio()))).toBe(true);
    expect(isNegotiatingClient(createNewClient(stdio()) as Client)).toBe(false);
  });

  it("stashes the SAME stdio config key as the v1 transport factory", async () => {
    const config = stdio();
    const v2 = (await createNegotiatingTransport(config)) as unknown as {
      __flujoStdioKey?: string;
      __flujoKind?: string;
    };
    const v1 = (await createTransport(config)) as unknown as {
      __flujoStdioKey?: string;
    };

    expect(v2.__flujoKind).toBe("stdio");
    expect(v2.__flujoStdioKey).toBe(stdioConfigKey(config as MCPStdioConfig));
    expect(v2.__flujoStdioKey).toBe(v1.__flujoStdioKey);
  });

  it("hands the SDK a stdio subclass, so the server/discover probe runs on FLUJO's own process, and defers MRTR attachment", async () => {
    const v2 = (await createNegotiatingTransport(stdio())) as V2StdioClientTransport & {
      __flujoKind?: string;
    };
    const controller = getStdioOAuthMrtrController(v2);

    expect(v2.__flujoKind).toBe("stdio");
    expect(v2).toBeInstanceOf(V2StdioClientTransport);
    // The SDK clones only its exact base class into a hidden probe process.
    expect(Object.getPrototypeOf(v2)).not.toBe(V2StdioClientTransport.prototype);
    expect(Object.prototype.hasOwnProperty.call(Object.getPrototypeOf(v2), "_dispose")).toBe(false);
    expect(controller).toBeDefined();
    expect(controller).not.toBe(v2);

    // connect() installs the SDK callbacks before FLUJO activates the adapter.
    const prototype = Object.getPrototypeOf(v2);
    v2.onmessage = jest.fn();
    activateStdioOAuthMrtrController(v2);
    expect(Object.getPrototypeOf(v2)).toBe(prototype);
    expect(getStdioOAuthMrtrController(v2)).toBe(controller);
  });

  it("asks stdio servers server/discover with a bounded probe, remote servers in auto mode", () => {
    const negotiation = (client: unknown) => (client as { _versionNegotiation: unknown })._versionNegotiation;
    expect(negotiation(createNegotiatingClient(stdio()))).toEqual({ mode: "auto", probe: { timeoutMs: 20_000 } });
    expect(negotiation(createNegotiatingClient(streamable()))).toEqual({ mode: "auto" });
  });

  it("stashes kind + http key on streamable transports and refuses websocket", async () => {
    const v2 = (await createNegotiatingTransport(streamable())) as unknown as {
      __flujoHttpKey?: string;
      __flujoKind?: string;
    };
    expect(v2.__flujoKind).toBe("streamable");
    expect(typeof v2.__flujoHttpKey).toBe("string");

    await expect(createNegotiatingTransport({
        name: "ws",
        transport: "websocket",
        websocketUrl: "ws://x",
      } as unknown as MCPServerConfig)).rejects.toThrow(/websocket/i);
  });
});
