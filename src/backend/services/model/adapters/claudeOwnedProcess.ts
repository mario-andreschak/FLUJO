import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import type { SpawnOptions, SpawnedProcess } from '@anthropic-ai/claude-agent-sdk';
import { performance } from 'node:perf_hooks';
import { assertFolderForPrograms } from '@/utils/process/assertFolderForPrograms';
import { endsWithFlujo } from '@/utils/process/endsWithFlujo';
import { captureRuntimeChildIdentity, type RuntimeProcessIdentity } from '@/backend/services/enduringAgents/runtimeLock';
import { createProgressSignal } from '@/utils/progressWait';
import { settleChildProcess, type ChildExit } from '@/utils/process/settleChildProcess';

export interface ClaudeOwnedProcessRegistration {
  readonly identity: Readonly<RuntimeProcessIdentity>;
  /** Requests SDK cancellation; does not certify exit or bypass its EOF grace. */
  requestStop(): void;
  readonly exit: Promise<ChildExit>;
  /** Separate stream teardown evidence; exit alone does not certify pipe close. */
  readonly close: Promise<void>;
  /** Exit and pipe close, bounded: a silent child's process tree is ended (settleChildProcess). */
  settle(): Promise<ChildExit>;
}

const registrationRoot = globalThis as typeof globalThis & { __flujoClaudeOwnedRegistrations?: WeakMap<object, object | undefined> };
const registrations = registrationRoot.__flujoClaudeOwnedRegistrations ??= new WeakMap<object, object | undefined>();
export function assertClaudeOwnedProcessRegistration(value: unknown, owner: object): asserts value is ClaudeOwnedProcessRegistration {
  if (!value || typeof value !== 'object' || !registrations.has(value) || registrations.get(value) !== owner) {
    throw new Error('Owned Claude process registration is unavailable or mismatched.');
  }
}

/** Prepared integration seam. The host must supply durable registration and
 * gate first prompt on ready, and await exit AND close before releasing its
 * Original/budget hold. It must bind registration to the accepted invocation
 * and retain the hold on registration failure or unknown exit. Installing
 * this hook alone does not implement that host protocol. One hook owns one child. */
export function createClaudeOwnedProcessSpawner(input: {
  requestSdkStop(): void;
  register(process: ClaudeOwnedProcessRegistration): Promise<void>;
  stderr?: (chunk: string) => void;
  /** Runtime Original capability; never serialized into command or SDK input. */
  owner?: object;
}): {
  spawnClaudeCodeProcess(options: SpawnOptions): SpawnedProcess;
  readonly ready: Promise<ClaudeOwnedProcessRegistration>;
} {
  let resolve!: (value: ClaudeOwnedProcessRegistration) => void;
  let reject!: (error: unknown) => void;
  const ready = new Promise<ClaudeOwnedProcessRegistration>((yes, no) => { resolve = yes; reject = no; });
  // SDK startup can fail before its caller awaits readiness. Keep the rejection
  // observable to that caller without generating an unhandled rejection.
  void ready.catch(() => {});
  let spawned = false;
  return {
    ready,
    spawnClaudeCodeProcess(options) {
      if (spawned) throw new Error('Owned Claude process hook cannot be reused.');
      spawned = true;
      let child: ChildProcessWithoutNullStreams;
      const spawnedAt = performance.now();
      try {
        assertFolderForPrograms(options.cwd);
        child = spawn(options.command, options.args, {
          // Next augments ProcessEnv with mandatory NODE_ENV; the SDK allows
          // arbitrary replacement environments. Preserve its map.
          cwd: options.cwd, env: { ...options.env, ...endsWithFlujo() } as NodeJS.ProcessEnv, signal: options.signal,
          stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
          // Leading its own process group lets a stuck stop reach the helpers it started.
          detached: process.platform !== 'win32',
        });
      } catch (error) {
        reject(error);
        throw error;
      }
      // SpawnedProcess exposes no stderr stream. Always drain it so a verbose
      // child cannot block; the host may route its tail to the SDK stderr sink.
      const progress = createProgressSignal();
      child.stderr.on('data', chunk => {
        progress.advance();
        try { input.stderr?.(String(chunk)); } catch { /* Observation cannot strand the child. */ }
      });
      const exit = new Promise<ChildExit>(done => {
        child.once('exit', (code, signal) => { progress.advance(); done(Object.freeze({ code, signal })); });
      });
      const close = new Promise<void>(done => { child.once('close', () => done()); });
      child.on('error', error => { reject(error); });
      child.once('spawn', () => {
        void (async () => {
          try {
            const identity = Object.freeze(await captureRuntimeChildIdentity(child.pid!));
            const startupMs = performance.now() - spawnedAt;
            // A fast exit during probing cannot become a live registration.
            if (child.exitCode !== null || child.signalCode !== null) throw new Error('Child exited before registration.');
            const registration = Object.freeze({ identity, requestStop: () => input.requestSdkStop(), exit, close,
              settle: () => settleChildProcess(child, { what: 'Claude Code process', exit, close, startupMs, progress }) });
            registrations.set(registration, input.owner);
            await input.register(registration);
            resolve(registration);
          } catch (error) {
            reject(error);
            try { input.requestSdkStop(); } catch { /* Registration remains rejected. */ }
          }
        })();
      });
      return child;
    },
  };
}
