import type { ChildProcess } from 'node:child_process';
import { ProcessTree, type Program } from '../../../../bin/process-tree.mjs';
import { createLogger } from '@/utils/logger';
import { killProcessTreeAndWait, treeProgramsEnd, waitForExit, type KillTreeResult } from '@/utils/process/killProcessTree';

const log = createLogger('backend/services/mcp/stdioProcess');

interface StdioServer {
  tree?: ProcessTree;
  ending?: Promise<KillTreeResult>;
}

interface StdioTransport {
  start(): Promise<void>;
  close(): Promise<void>;
}

export interface StdioPatience {
  /** How long the server may take to end by itself once its input is closed. */
  gracePeriodMs: number;
  /** How long it may take after SIGTERM before SIGKILL. */
  killEscalationMs: number;
}

/** The waits of the SDK's own close, which reaches only the first program. */
const SDK_PATIENCE: StdioPatience = { gracePeriodMs: 2000, killEscalationMs: 2000 };

const runtime = globalThis as typeof globalThis & { __flujoStdioServers?: Map<ChildProcess, StdioServer> };
const servers = runtime.__flujoStdioServers ??= new Map<ChildProcess, StdioServer>();

const hasExited = (child: ChildProcess) => child.exitCode !== null || child.signalCode !== null;

function follow(child: ChildProcess, startedAt?: number): StdioServer {
  const known = servers.get(child);
  if (known) return known;
  const tree = child.pid ? new ProcessTree(child.pid, { startedAt }) : undefined;
  const server: StdioServer = { tree };
  servers.set(child, server);
  child.once('exit', () => { tree?.rootHasEnded(); });
  // Nobody can reach any more what a server that ended by itself left running, except what stands apart from it.
  child.once('close', () => { void endStdioServer(child, SDK_PATIENCE, { sparesOthers: true }); });
  return server;
}

async function closeInputThenEnd(child: ChildProcess, { tree }: StdioServer, patience: StdioPatience, sparesOthers: boolean): Promise<KillTreeResult> {
  // What the server put in a process group of its own is meant to outlive it, such as the person's browser.
  const isItsOwn = ({ group }: Program) => group === tree?.group;
  await tree?.look();
  if (child.stdin && !child.stdin.destroyed) child.stdin.end();
  const startedAt = Date.now();
  const endedByItself = await waitForExit(child, patience.gracePeriodMs)
    && (!tree || await treeProgramsEnd(tree, startedAt + patience.gracePeriodMs - Date.now(), isItsOwn));
  if (endedByItself) return { exited: true, forced: false, durationMs: Date.now() - startedAt, pid: child.pid };
  log.warn(`Tool server ${child.pid} or a program it started still runs ${patience.gracePeriodMs} ms after its input was closed; ending it with everything it started.`);
  const ended = await killProcessTreeAndWait(child, { graceMs: patience.killEscalationMs, finalWaitMs: patience.killEscalationMs, tree, ...(sparesOthers ? { counts: isItsOwn } : {}) });
  return { ...ended, durationMs: Date.now() - startedAt };
}

/**
 * Closes the input of a tool server, lets it finish, and then ends it with every program behind it. Many servers run
 * behind a wrapper such as `npx`. Whoever asks first sets the waits; everyone else waits for the same end.
 */
export function endStdioServer(child: ChildProcess, patience: StdioPatience, { sparesOthers = false } = {}): Promise<KillTreeResult> {
  if (hasExited(child) && !servers.has(child)) return Promise.resolve({ exited: true, forced: false, durationMs: 0, pid: child.pid });
  const server = follow(child);
  server.ending ??= closeInputThenEnd(child, server, patience, sparesOthers)
    .then((result) => {
      if (result.exited) servers.delete(child);
      return result;
    })
    .finally(() => { server.ending = undefined; });
  return server.ending;
}

/** FLUJO itself ends now: so does whatever still runs of its tool servers. */
export async function endStdioServersNow(): Promise<void> {
  await Promise.all([...servers].map(([child, { tree }]) => tree ? tree.kill() : killProcessTreeAndWait(child)));
}

/** Makes every close of the transport, also the SDK's own after a failed connect, end the programs behind a wrapper too. */
export function attachWholeServerEnd(transport: StdioTransport): void {
  const start = transport.start.bind(transport);
  const close = transport.close.bind(transport);
  const currentChild = () => (transport as { _process?: ChildProcess })._process;
  let closed = false;
  transport.start = async () => {
    if (closed) throw new Error('The connection was closed before its program started.');
    const startedAt = Date.now();
    await start();
    const child = currentChild();
    if (!child) return;
    const { tree } = follow(child, startedAt);
    void tree?.look();
    // Whoever answers runs by now, so it stays known when the wrapper before it ends.
    child.stdout?.once('data', () => { void tree?.look(); });
  };
  transport.close = async () => {
    closed = true;
    const child = currentChild();
    if (child) await endStdioServer(child, SDK_PATIENCE);
    await close();
  };
}
