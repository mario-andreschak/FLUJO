/**
 * Regression tests for the MCP restart death-spiral (connection.ts half).
 *
 * Root cause 1 (Finding A): shouldRecreateClient compared the transport's REWRITTEN
 * spawn params (bare `node` -> absolute path, .bat -> cmd.exe) against the RAW config,
 * so a byte-identical config always read as "parameters changed" and every reconnect
 * attempt killed and respawned a healthy server.
 *
 * Root cause 2 (Finding B): safelyCloseClient called client.close() while the child was
 * still shutting down; the SDK's hardcoded stdin -> 2s -> SIGTERM -> 2s -> SIGKILL
 * ladder then hard-killed servers mid-teardown (orphaning their own child processes).
 * The fix waits for the child's exit before client.close().
 *
 * Issue #413 changed the escalation half: instead of signalling the immediate child
 * (usually only a shell / npx wrapper, which orphans the real server and everything it
 * spawned), safelyCloseClient now escalates through the awaited, exit-verifying
 * killProcessTreeAndWait, which terminates the whole descendant tree and REPORTS
 * whether it actually died. These tests therefore assert the tree-teardown contract:
 * stdin-first grace, exactly one awaited tree kill, no direct child signalling, and a
 * bounded close that still tears the client down when the tree refuses to die. The
 * ladder itself runs against real programs in "a tool server behind a wrapper".
 */
import type { ChildProcess } from "child_process";
import { ProcessTree } from "../../bin/process-tree.mjs";
import { EventEmitter, once } from "events";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
let mockCurrentConfig: MCPStdioConfig | undefined;
jest.mock('@/backend/services/mcp/config', () => ({
  loadServerConfigs: jest.fn(async () => mockCurrentConfig ? [mockCurrentConfig] : []),
}));

jest.mock("@/utils/process/killProcessTree", () => {
  const actual = jest.requireActual("@/utils/process/killProcessTree");
  return {
    ...actual,
    killProcessTreeAndWait: jest.fn(actual.killProcessTreeAndWait),
  };
});

import { createNegotiatingTransport } from "@/backend/services/mcp/negotiatingClient";
import {
  createStdioTransport,
  shouldRecreateClient,
  safelyCloseClient,
  capabilityKey,
} from "@/backend/services/mcp/connection";
import { MCPServerConfig, type MCPStdioConfig } from "@/shared/types/mcp";
import { endStdioServer, endStdioServersNow } from "@/backend/services/mcp/stdioProcess";
import { killProcessTreeAndWait } from "@/utils/process/killProcessTree";
import { installTrustedHostProfile } from './fixtures/trustedHostProfile';
import { PRIVATE_READ_TEST_MS } from '../helpers/privateReadTime';
import { waitUntil } from '../helpers/waitFor';

const killProcessTreeAndWaitMock = jest.mocked(killProcessTreeAndWait);
let approved: ReturnType<typeof installTrustedHostProfile>;
beforeEach(() => {
  mockCurrentConfig = undefined;
  approved = installTrustedHostProfile({ name: 'wa-test', environmentNames: ['TOKEN'],
    nodeSource: "process.stdin.resume(); process.stdin.on('end', () => setTimeout(() => process.exit(0), 3000));" });
});
afterEach(() => approved.restore());

function stdioConfig(overrides: Record<string, unknown> = {}): MCPServerConfig {
  const config = { ...approved.config, ...overrides,
    env: { ...approved.config.env, ...(overrides.env as MCPStdioConfig['env'] ?? {}) },
    args: [...approved.config.args!, ...(overrides.args as string[] ?? [])] } as MCPStdioConfig;
  approved.approve(config);
  mockCurrentConfig = config;
  return config;
}

/** Fake client wrapping a transport; shouldRecreateClient only reads transport + cap key. */
function fakeClientFor(transport: unknown, config: MCPServerConfig): Client {
  return {
    transport,
    // Mirrors capabilityKey() in connection.ts (sampling + elicitation). Roots are NOT part
    // of the key (issue 46): the capability is always declared and roots changes never rebuild.
    __flujoCapKey: capabilityKey(config),
  } as unknown as Client;
}

describe("shouldRecreateClient stdio config comparison", () => {
  it("keeps a byte-identical approved Node config unchanged and refuses a legacy bare command", async () => {
    // Bare `node` is rewritten to an absolute path at transport creation time
    // (resolveNodeCommand). The old comparison read that as "parameters changed" and
    // killed a healthy server on every reconnect attempt.
    const config = stdioConfig();
    const transport = await createStdioTransport(config);
    const client = fakeClientFor(transport, config);

    const result = shouldRecreateClient(client, stdioConfig());
    expect(result).toEqual({ needsNewClient: false });
    await expect(createStdioTransport({ ...config, command: 'node' } as MCPStdioConfig)).rejects.toThrow(expect.objectContaining({ code: 'HOST_POLICY_INVALID' }));
  });

  it("detects a real args change", async () => {
    const config = stdioConfig();
    const transport = await createStdioTransport(config);
    const client = fakeClientFor(transport, config);

    const result = shouldRecreateClient(
      client,
      stdioConfig({ args: ["dist/other.js"] }),
    );
    expect(result.needsNewClient).toBe(true);
    expect(result.reason).toBe("Connection parameters changed");
  });

  it("detects a real env change, including { value } shaped secrets", async () => {
    const config = stdioConfig({ env: { TOKEN: { value: "a" } } });
    const transport = await createStdioTransport(config);
    const client = fakeClientFor(transport, config);

    // Same value in flat form is NOT a change...
    expect(
      shouldRecreateClient(client, stdioConfig({ env: { TOKEN: "a" } }))
        .needsNewClient,
    ).toBe(false);
    // ...a different value is.
    expect(
      shouldRecreateClient(client, stdioConfig({ env: { TOKEN: "b" } }))
        .needsNewClient,
    ).toBe(true);
  });

  it("rebuilds when the effective runtime-home isolation policy changes", async () => {
    const config = stdioConfig();
    const transport = await createStdioTransport(config, {
      isolateRuntimeHome: false,
    });
    const client = fakeClientFor(transport, config);

    expect(
      shouldRecreateClient(client, config, false, {
        isolateRuntimeHome: false,
      }),
    ).toEqual({ needsNewClient: false });
    expect(
      shouldRecreateClient(client, config, false, {
        isolateRuntimeHome: true,
      }),
    ).toEqual({
      needsNewClient: true,
      reason: "Connection parameters changed",
    });
  });

  it("rebuilds a transport that has no config key (created before the key mechanism)", () => {
    const config = stdioConfig();
    const bareTransport = new StdioClientTransport({
      command: "node",
      args: [],
    });
    const client = fakeClientFor(bareTransport, config);

    const result = shouldRecreateClient(client, config);
    expect(result.needsNewClient).toBe(true);
  });
});

interface FakeStdin {
  destroyed: boolean;
  end: jest.Mock;
}

class FakeChild extends EventEmitter {
  /** Above the highest id Linux gives to a program, so it can never name a real one. */
  pid = 4_194_305;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  killed = false;
  stdin: FakeStdin;
  kill: jest.Mock;

  constructor() {
    super();
    this.stdin = { destroyed: false, end: jest.fn() };
    this.kill = jest.fn(() => {
      this.killed = true;
      return true;
    });
  }

  exitNow(code: number): void {
    this.exitCode = code;
    this.emit("exit", code, null);
  }
}

function clientWithChild(child: FakeChild, events: string[]): Client {
  // A real StdioClientTransport (never started) passes the instanceof check; the child
  // is injected where the transport would keep its spawned process.
  const transport = new StdioClientTransport({ command: "node", args: [] });
  (transport as unknown as { _process: unknown })._process = child;
  return {
    transport,
    close: jest.fn(async () => {
      events.push("client.close");
    }),
  } as unknown as Client;
}

describe("safelyCloseClient graceful shutdown", () => {
  it("unwraps protocol decorators before inspecting the stdio child process", async () => {
    const events: string[] = [];
    const child = new FakeChild();
    child.stdin.end.mockImplementation(() => {
      events.push("stdin.end");
      child.exitNow(0);
    });
    const client = clientWithChild(child, events);
    const inner = client.transport;
    (client as unknown as { transport: unknown }).transport = {
      __flujoInnerTransport: inner,
    };

    await safelyCloseClient(client, "decorated-stdio", undefined, {
      gracePeriodMs: 2000,
    });

    expect(events).toEqual(["stdin.end", "client.close"]);
    expect(child.kill).not.toHaveBeenCalled();
  });

  it("waits for the child to exit after stdin close BEFORE calling client.close(), no kill", async () => {
    const events: string[] = [];
    const child = new FakeChild();
    child.stdin.end.mockImplementation(() => {
      events.push("stdin.end");
      setTimeout(() => {
        events.push("exit");
        child.exitNow(0);
      }, 20);
    });
    const client = clientWithChild(child, events);

    await safelyCloseClient(client, "wa-test", undefined, {
      gracePeriodMs: 2000,
    });

    // The old implementation called client.close() immediately after stdin.end, letting
    // the SDK's 2s kill ladder land mid-teardown. Order is the regression assertion.
    expect(events).toEqual(["stdin.end", "exit", "client.close"]);
    expect(child.kill).not.toHaveBeenCalled();
  });

  it("accepts a successful descendant-aware tree termination", async () => {
    const events: string[] = [];
    const child = new FakeChild();
    child.stdin.end.mockImplementation(() => {});
    const client = clientWithChild(child, events);
    killProcessTreeAndWaitMock.mockResolvedValueOnce({
      exited: true,
      forced: true,
      durationMs: 5,
    });

    const result = await safelyCloseClient(client, "wa-test", undefined, {
      gracePeriodMs: 30,
      killEscalationMs: 1000,
    });

    expect(killProcessTreeAndWaitMock).toHaveBeenCalledWith(child, expect.objectContaining({
      graceMs: 1000,
      finalWaitMs: 1000,
    }));
    expect(result).toMatchObject({ exited: true, forced: true });
    expect(child.kill).not.toHaveBeenCalled();
    expect(events).toContain("client.close");
  });

  it("reports unknown after unresolved forced escalation instead of certifying exit", async () => {
    const child = new FakeChild();
    const client = clientWithChild(child, []);
    killProcessTreeAndWaitMock.mockResolvedValueOnce({ exited: false, forced: true, durationMs: 5 });
    const result = await safelyCloseClient(client, "unresolved", undefined, {
      gracePeriodMs: 5, killEscalationMs: 5,
    });
    expect(result).toMatchObject({ exited: false, forced: true, processOwnership: 'owned',
      exitOutcome: 'unknown', errorClassification: 'exit_unobserved' });
  });

  it("lets a REAL child with slow teardown exit naturally instead of being killed", async () => {
    // Real-process integration check for Finding B: a server that needs ~3s to shut
    // down after stdin closes (e.g. a browser teardown). The SDK's own close() ladder
    // SIGTERMs at 2s; the old safelyCloseClient invoked it immediately, so this child
    // died with a signal. The fixed version waits for the natural exit first.
    const config = stdioConfig();
    const transport = await createStdioTransport(config);
    await transport.start();
    const child = (
      transport as unknown as {
        _process: { exitCode: number | null; signalCode: string | null };
      }
    )._process;
    expect(child).toBeDefined();

    // Client stub whose close() runs the REAL SDK transport close (the kill ladder).
    const client = {
      transport,
      close: () => transport.close(),
    } as unknown as Client;
    await safelyCloseClient(client, "slow-teardown", undefined, {
      gracePeriodMs: 10000,
    });

    expect(child.signalCode).toBeNull(); // not SIGTERM/SIGKILLed
    expect(child.exitCode).toBe(0); // exited on its own terms
  }, Math.max(20_000, PRIVATE_READ_TEST_MS));

  it("skips the wait entirely when the child has already exited", async () => {
    const events: string[] = [];
    const child = new FakeChild();
    child.exitCode = 0; // already gone
    const client = clientWithChild(child, events);

    await safelyCloseClient(client, "wa-test", undefined, {
      gracePeriodMs: 10000,
    });

    expect(child.stdin.end).not.toHaveBeenCalled();
    expect(child.kill).not.toHaveBeenCalled();
    expect(events).toEqual(["client.close"]);
  });
});

/**
 * Like `npx`: this wrapper starts the real server (`tool`) and hands it its own input and output. The tool ignores
 * every request to stop and has opened a program in a process group of its own, as browser libraries do.
 * On Windows Node.js ends its children when it ends, except detached ones; other wrappers never do.
 */
const WRAPPED_DEAF_TOOL = `
const { spawn } = require('node:child_process');
const start = (role, options) => spawn(process.execPath, [__filename, role], { windowsHide: true, detached: process.platform === 'win32', ...options });
const role = process.argv[2];
if (role === 'browser' || role === 'tool') {
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(signal, () => {});
  setInterval(() => {}, 1000);
}
if (role === 'tool') {
  const browser = start('browser', { detached: true, stdio: 'ignore' });
  console.log(JSON.stringify({ jsonrpc: '2.0', method: 'started', params: { pids: [process.pid, browser.pid] } }));
}
if (role === 'abandons') {
  const tool = start('tool', { stdio: ['ignore', 'pipe', 'ignore'] });
  tool.stdout.once('data', (told) => process.stdout.write(told));
  process.stdin.on('end', () => process.exit(0)).resume();
}
if (role === 'stays' || role === 'leaves') {
  start('tool', { stdio: 'inherit' });
  if (role === 'leaves') { process.stdin.on('end', () => process.exit(0)).resume(); }
}
`;

describe.each([["v1", createStdioTransport], ["v2", createNegotiatingTransport]] as const)(
  "a tool server behind a wrapper (%s)", (_generation, createStdio) => {
    const patience = { gracePeriodMs: 300, killEscalationMs: 300 };
    let pids: number[] = [];

    const runs = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
    const endsEverything = () => waitUntil(() => !pids.some(runs), { waitingFor: "the wrapper, the tool and its browser to end" });

    async function startWrapped(role: "stays" | "leaves" | "abandons") {
      const wrapped = installTrustedHostProfile({ name: "wrapped", nodeSource: WRAPPED_DEAF_TOOL, args: [role] });
      const { restore } = approved;
      approved = { ...wrapped, restore: () => { wrapped.restore(); restore(); } };
      mockCurrentConfig = wrapped.config;
      const transport = await createStdio(wrapped.config);
      const started = new Promise<number[]>((resolve) => {
        transport.onmessage = (message: unknown) => resolve((message as { params: { pids: number[] } }).params.pids);
      });
      await transport.start();
      const wrapper = (transport as unknown as { _process: ChildProcess })._process;
      pids = [wrapper.pid!, ...await started];
      expect(pids.filter(runs)).toHaveLength(3);
      // FLUJO looks as soon as the tool answers, and this later look ends after that one.
      await new ProcessTree(wrapper.pid!).look();
      return { transport, wrapper, client: { transport, close: () => transport.close() } as unknown as Client };
    }

    afterEach(() => { for (const pid of pids.splice(0)) if (runs(pid)) process.kill(pid, "SIGKILL"); });

    it("ends the tool and what it opened when the server is switched off", async () => {
      const { client } = await startWrapped("stays");
      await expect(safelyCloseClient(client, "wrapped", undefined, patience)).resolves.toMatchObject({ exited: true, forced: true });
      expect(pids.filter(runs)).toEqual([]);
    }, PRIVATE_READ_TEST_MS);

    it("ends them too when the SDK closes the connection itself, as after a failed connect", async () => {
      const { transport, client } = await startWrapped("stays");
      const closed = transport.close();
      await expect(safelyCloseClient(client, "wrapped", undefined, patience)).resolves.toMatchObject({ exited: true, forced: true });
      expect(pids.filter(runs)).toEqual([]);
      await closed;
    }, PRIVATE_READ_TEST_MS);

    it("ends everything at once when FLUJO itself ends", async () => {
      await startWrapped("stays");
      await endStdioServersNow();
      await endsEverything();
    }, PRIVATE_READ_TEST_MS);

    it("ends the tool when only its wrapper leaves on request", async () => {
      const { client } = await startWrapped("leaves");
      await expect(safelyCloseClient(client, "wrapped", undefined, patience)).resolves.toMatchObject({ exited: true, forced: true });
      expect(pids.filter(runs)).toEqual([]);
    }, PRIVATE_READ_TEST_MS);

    it("ends the tool when its wrapper was already gone", async () => {
      const { client, wrapper } = await startWrapped("stays");
      const gone = once(wrapper, "exit");
      wrapper.kill("SIGKILL");
      await gone;
      await expect(safelyCloseClient(client, "wrapped", undefined, patience)).resolves.toMatchObject({ exited: true, forced: true });
      expect(pids.filter(runs)).toEqual([]);
    }, PRIVATE_READ_TEST_MS);

    it("ends what a server leaves behind that ends without being asked, but not what stands apart from it", async () => {
      const { wrapper } = await startWrapped("abandons");
      const closed = once(wrapper, "close");
      wrapper.stdin!.end();
      await closed;
      await endStdioServer(wrapper, patience);
      const standsApart = process.platform === "win32" ? [] : [pids[2]];
      expect(pids.filter(runs)).toEqual(standsApart);
    }, PRIVATE_READ_TEST_MS);
  },
);
