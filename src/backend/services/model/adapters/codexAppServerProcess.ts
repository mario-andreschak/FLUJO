import { spawn } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { getHeapStatistics } from 'node:v8';
import { assertFolderForPrograms } from '@/utils/process/assertFolderForPrograms';
import { endsWithFlujo } from '@/utils/process/endsWithFlujo';
import { endProcessGroup, killProcessTree } from '@/utils/process/killProcessTree';
import { endWindowsOrphans } from '@/utils/process/windowsPrograms';
import { createProgressSignal } from '@/utils/progressWait';
import { childQuietAllowanceMs, settleChildProcess, type ChildExit } from '@/utils/process/settleChildProcess';
import { assertHostAccess } from '@/backend/services/accounts/hostAccess';
import { captureRuntimeChildIdentity, probeRuntimeProcessIdentity, type RuntimeProcessIdentity } from '@/backend/services/enduringAgents/runtimeLock';

export interface CodexOwnedProcessRegistration {
  readonly identity: Readonly<RuntimeProcessIdentity>;
  requestStop(): void;
  readonly exit: Promise<ChildExit>;
  /** Codex exited and FLUJO read everything it wrote. What it left running may still be ending. */
  readonly ended: Promise<void>;
  /** Codex and everything it left running ended, and nothing holds its output any more. */
  readonly close: Promise<void>;
  /** Exit and close, bounded: a silent child's process tree is ended (settleChildProcess). */
  settle(): Promise<ChildExit>;
}

const registrationRoot = globalThis as typeof globalThis & { __flujoCodexOwnedRegistrations?: WeakMap<object, object> };
const registrations = registrationRoot.__flujoCodexOwnedRegistrations ??= new WeakMap<object, object>();
const probeRoot=globalThis as typeof globalThis & {__flujoCodexOwnedProbes?:WeakMap<object,()=>Promise<boolean>>};
const probes=probeRoot.__flujoCodexOwnedProbes??=new WeakMap<object,()=>Promise<boolean>>();
export function assertCodexOwnedProcessRegistration(value: unknown, owner: object): asserts value is CodexOwnedProcessRegistration {
  if (!value || typeof value !== 'object' || registrations.get(value) !== owner) {
    throw new Error('Owned Codex process registration is unavailable or mismatched.');
  }
}

/** Return the same owned registration only after a fresh positive OS birth
 * observation. Session phases, JSON identities and PID-only probes cannot pass. */
export async function probeCodexOwnedProcessRegistration(value:unknown,owner:object):Promise<CodexOwnedProcessRegistration|null> {
  assertCodexOwnedProcessRegistration(value,owner);
  return await probes.get(value)?.() ? value : null;
}

type Message = {id?: number | string; method?: string; params?: unknown; result?: unknown; error?: unknown};
type Pending = {resolve(value: unknown): void; reject(error: unknown): void; timer: NodeJS.Timeout};
/** A received rejection is distinct from an uncertain transport submission. */
export class CodexAppServerRpcError extends Error {
  constructor(readonly code: number) {
    super(`Codex rejected the request (${code}).`);
    this.name = 'CodexAppServerRpcError';
  }
}
/** Only explicit, locally constructed refusals are returned to server requests. */
export class CodexAppServerRequestError extends Error {
  constructor(readonly code: number, message: string) { super(message); }
}
export type CodexAppServerRequest = Readonly<{ id: number | string; method: string; params: unknown }>;
/** One message, such as a tool result Codex repeats, may take this much of the memory FLUJO has. */
const MAX_FRAME_BYTES = Math.max(8 * 1024 * 1024, Math.floor(getHeapStatistics().heap_size_limit / 16));
const MAX_PENDING = 32;
const METHODS = new Set(['initialize', 'account/read', 'account/login/start', 'account/rateLimits/read', 'model/list', 'thread/start', 'thread/resume', 'thread/read', 'thread/fork', 'thread/turns/list', 'thread/compact/start', 'turn/start', 'turn/steer', 'turn/interrupt']);

/** Own the public app-server child at birth. Registration precedes all wire input.
 * This transport does not by itself qualify a model, tool inventory, or Original.
 */
export async function startOwnedCodexAppServer(input: {
  executable: string; args?: string[]; env: NodeJS.ProcessEnv; cwd: string; owner: object;
  register(process: CodexOwnedProcessRegistration): Promise<void>;
  signal?: AbortSignal; onNotification(message: Readonly<Message>): void;
  onRequest?(request: CodexAppServerRequest, signal: AbortSignal): Promise<unknown>;
  admissionTimeoutMs?: number;
}) {
  input.signal?.throwIfAborted();
  await assertHostAccess('command-line-model');
  const admissionTimeoutMs=input.admissionTimeoutMs ?? 30000;
  if(!Number.isInteger(admissionTimeoutMs) || admissionTimeoutMs<1 || admissionTimeoutMs>30000)throw new Error('Invalid Codex admission timeout.');
  // Codex starts helpers of its own (git, tool servers) and does not stop them
  // when it exits. On POSIX it leads its own process group, so a forced stop
  // reaches them; Windows stops the tree. What it left behind is ended once it
  // exited, and nobody waits for that.
  assertFolderForPrograms(input.cwd);
  const spawnedAt = performance.now();
  const startedAt = Date.now();
  const progress = createProgressSignal();
  const child = spawn(input.executable, input.args ?? ['app-server', '--stdio'], {
    env: { ...input.env, ...endsWithFlujo() }, cwd: input.cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32',
  });
  let exited = false, closed = false, stopping = false, registered = false, sequence = 0, chunks = 0, startupMs = 0;
  let unfinished: Buffer[] = [], unfinishedBytes = 0;
  const pending = new Map<number, Pending>();
  const incoming = new Map<number | string, { controller: AbortController; threadId: unknown; turnId: unknown }>();
  const clearIncoming = () => {
    for (const entry of incoming.values()) entry.controller.abort();
    incoming.clear();
  };
  const unavailable = () => new Error('Owned Codex app-server transport is unavailable.');
  const rejectPending = (error: unknown) => {
    for (const entry of pending.values()) {clearTimeout(entry.timer);entry.reject(error);}
    pending.clear();
  };
  const exit = new Promise<ChildExit>(resolve => {
    child.once('exit', (code, signal) => {exited=true;child.stdout.resume();progress.advance();resolve(Object.freeze({code,signal}));});
  });
  // A program that could not be started never sends 'exit', only 'error' and
  // 'close', and leaves nothing behind.
  const leftoversEnded = child.pid === undefined ? Promise.resolve(true) : exit.then(() => process.platform === 'win32'
    ? endWindowsOrphans(child.pid!, { startedAt, endedAt: Date.now() }, childQuietAllowanceMs(startupMs))
    : endProcessGroup(child.pid));
  const pipesClosed = new Promise<void>(resolve => child.once('close', () => resolve()));
  // A helper that holds Codex's output keeps the pipes open long after Codex is
  // gone, so Codex's own end is its exit plus everything it had written by then.
  const outputRead = exit.then(async () => {
    for (let read = -1; read !== chunks;) {
      read = chunks;
      await new Promise(resolve => setTimeout(resolve, 20));
      await new Promise(resolve => setImmediate(resolve));
    }
  });
  let cancelEscalation: (() => void) | undefined;
  const ended = Promise.race([pipesClosed, outputRead]).then(() => {
    closed=true;clearIncoming();rejectPending(unavailable());input.signal?.removeEventListener('abort', abort);cancelEscalation?.();
  });
  const close = Promise.all([ended, pipesClosed, leftoversEnded]).then(() => {});
  // Whatever still holds the pipes then is out of reach: they are closed on this side.
  void exit.then(() => settle()).catch(() => {});
  const requestStop = () => {
    stopping=true;clearIncoming();
    if (exited || closed || cancelEscalation) return;
    const cancelTree = killProcessTree(child);
    // Stop Codex itself even when the tree stop cannot run (no taskkill).
    const fallback = setTimeout(() => { if (!exited) child.kill('SIGKILL'); }, 2000);
    fallback.unref();
    cancelEscalation = () => { cancelTree(); clearTimeout(fallback); };
  };
  const abort = () => {rejectPending(unavailable());requestStop();};
  input.signal?.addEventListener('abort',abort,{once:true});
  if (input.signal?.aborted) abort();
  child.on('error', error => {rejectPending(error);requestStop();});
  child.stdin.on('error', error => {rejectPending(error);requestStop();});
  // Drain diagnostics without forwarding auth, arguments or unbounded output.
  child.stderr.on('data', () => progress.advance());
  const write = (message: Message) => {
    if (!registered || exited || closed || stopping || input.signal?.aborted) throw unavailable();
    const bytes = Buffer.from(JSON.stringify(message)+'\n');
    if (bytes.length > MAX_FRAME_BYTES) throw unavailable();
    child.stdin.write(bytes);
  };
  child.stdout.on('data', (chunk: Buffer) => {
    chunks++;
    if (!exited) progress.advance();
    // Child output is not authority: unsolicited frames before admission or
    // after refusal must never reach a callback, even in one coalesced chunk.
    if (!registered || closed || stopping || input.signal?.aborted) {
      rejectPending(unavailable());
      if (!registered) requestStop();
      return;
    }
    let rest=chunk,newline;
    while ((newline=rest.indexOf(10)) >= 0) {
      if (!registered || closed || stopping || input.signal?.aborted) return;
      const line=Buffer.concat([...unfinished,rest.subarray(0,newline)]);
      unfinished=[];unfinishedBytes=0;rest=rest.subarray(newline+1);
      let message: Message;
      try {message=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(line));}
      catch {rejectPending(unavailable());requestStop();return;}
      if (!message || typeof message!=='object' || Array.isArray(message)) {rejectPending(unavailable());requestStop();return;}
      if (message.id !== undefined && !message.method) {
        const entry=typeof message.id==='number' ? pending.get(message.id) : undefined;
        if (!entry) {rejectPending(unavailable());requestStop();return;}
        pending.delete(message.id as number);clearTimeout(entry.timer);
        if (Object.hasOwn(message, 'result') === Object.hasOwn(message, 'error')) {
          entry.reject(unavailable()); rejectPending(unavailable()); requestStop(); return;
        }
        if (message.error !== undefined) {
          const error = message.error as { code?: unknown; message?: unknown } | null;
          if (!error || Array.isArray(error) || !Number.isSafeInteger(error.code) || typeof error.message !== 'string') { entry.reject(unavailable()); rejectPending(unavailable()); requestStop(); return; }
          entry.reject(new CodexAppServerRpcError(error.code as number));
        }
        else entry.resolve(message.result);
      } else if (message.id !== undefined && message.method) {
        if ((typeof message.id !== 'string' || !message.id || message.id.length > 256)
          && (typeof message.id !== 'number' || !Number.isSafeInteger(message.id))) {
          rejectPending(unavailable());requestStop();return;
        }
        if (typeof message.method !== 'string' || Object.hasOwn(message, 'result') || Object.hasOwn(message, 'error')) {
          rejectPending(unavailable());requestStop();return;
        }
        if (incoming.has(message.id)) continue;
        // Native admission hosts do not install this optional ordinary-input callback.
        if (!input.onRequest) {
          try {write({id:message.id,error:{code:-32601,message:'Server action is not authorized by this transport'}});}
          catch {requestStop();}
          continue;
        }
        const requestId = message.id;
        const controller = new AbortController();
        const params = message.params as { threadId?: unknown; turnId?: unknown } | null;
        const entry = { controller, threadId: params?.threadId, turnId: params?.turnId };
        incoming.set(requestId, entry);
        // Yield so a preceding turn/start acknowledgement installs its turn id first.
        void Promise.resolve().then(() => {
          if (incoming.get(requestId) !== entry || controller.signal.aborted) throw unavailable();
          return input.onRequest!(Object.freeze({ id: requestId,
            method: message.method!, params: message.params }), controller.signal);
        }).then(result => {
          if (incoming.get(requestId) === entry && !controller.signal.aborted) write({ id: requestId, result });
        }, error => {
          if (incoming.get(requestId) !== entry || controller.signal.aborted) return;
          write({ id: requestId, error: error instanceof CodexAppServerRequestError ? { code: error.code, message: error.message }
            : { code: -32603, message: 'FLUJO could not answer this request.' } });
        }).catch(() => { rejectPending(unavailable()); requestStop(); }).finally(() => {
          if (incoming.get(requestId) === entry) incoming.delete(requestId);
        });
      } else if (typeof message.method==='string') {
        if (message.method === 'turn/completed') {
          const params = message.params as { threadId?: unknown; turn?: { id?: unknown } } | null;
          for (const [requestId, entry] of incoming) if (entry.threadId === params?.threadId
            && typeof entry.turnId === 'string' && entry.turnId === params?.turn?.id) {
            incoming.delete(requestId);entry.controller.abort();
          }
        }
        if (message.method === 'serverRequest/resolved') {
          const params = message.params as { requestId?: number | string; threadId?: unknown } | null;
          const entry = params?.requestId !== undefined ? incoming.get(params.requestId) : undefined;
          if (entry && entry.threadId === params?.threadId) {
            incoming.delete(params!.requestId!);entry.controller.abort();
          }
        }
        try {input.onNotification(Object.freeze(message));}
        catch {rejectPending(unavailable());requestStop();return;}
      } else {rejectPending(unavailable());requestStop();return;}
    }
    if (!rest.length) return;
    unfinished.push(rest);unfinishedBytes+=rest.length;
    if (unfinishedBytes > MAX_FRAME_BYTES) {rejectPending(unavailable());requestStop();}
  });
  const endsWithin = async (milliseconds: number) => {
    let timer: NodeJS.Timeout | undefined;
    try {return await Promise.race([ended.then(()=>true),new Promise<boolean>(resolve=>{timer=setTimeout(()=>resolve(false),milliseconds);})]);}
    finally {if(timer)clearTimeout(timer);}
  };
  /** Ends Codex. What it left running ends behind it: `registration.settle()` waits for that too. */
  const stop = async () => {
    if (!closed) {
      stopping=true;clearIncoming();child.stdout.resume();child.stdin.end();
      // The pinned app-server drains RPC/session work after stdin EOF and bounds
      // its own shutdown at 45s. Do not kill a successful normal drain at 2s.
      // Cancellation still calls requestStop immediately through the abort hook.
      if (!await endsWithin(45000)) {requestStop();await settle();}
    }
    await ended;
  };
  const settle=()=>settleChildProcess(child,{what:'Codex app-server process',exit,close,startupMs,progress});
  try {
    await new Promise<void>((resolve,reject)=>{child.once('spawn',resolve);child.once('error',reject);});
    // The shared identity capture owns the bounded startup warmup. Retrying
    // that entire sequence here would multiply exhausted OS probes by three.
    const identity=Object.freeze(await captureRuntimeChildIdentity(child.pid!));
    if (exited || closed || stopping || input.signal?.aborted) throw unavailable();
    startupMs=performance.now()-spawnedAt;
    const registration=Object.freeze({identity,requestStop,exit,ended,close,settle});
    registrations.set(registration,input.owner);
    probes.set(registration,async()=>{
      if(exited||closed||stopping||input.signal?.aborted)return false;
      const live=await probeRuntimeProcessIdentity(identity);
      return live&&!exited&&!closed&&!stopping&&!input.signal?.aborted;
    });
    let admissionTimer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([input.register(registration),ended.then(()=>{throw unavailable();}),
        new Promise<never>((_,reject)=>{admissionTimer=setTimeout(()=>reject(unavailable()),admissionTimeoutMs);})]);
    } finally {if(admissionTimer)clearTimeout(admissionTimer);}
    if (exited || closed || stopping || input.signal?.aborted) throw unavailable();
    registered=true;
    return Object.freeze({registration,stop,
      notify(method: 'initialized') {write({method,params:{}});},
      /** Lets Codex wait while FLUJO is behind with its messages. An answer FLUJO waits for is always read. */
      holdOutput(hold: boolean) {if(hold && !pending.size && !exited && !stopping)child.stdout.pause();else child.stdout.resume();},
      request(method: string, params: unknown, timeoutMs=30000): Promise<unknown> {
        if (!METHODS.has(method) || pending.size >= MAX_PENDING || !Number.isInteger(timeoutMs) || timeoutMs<1 || timeoutMs>120000) return Promise.reject(unavailable());
        return new Promise((resolve,reject)=>{
          const id=++sequence;
          const timer=setTimeout(()=>{pending.delete(id);reject(unavailable());requestStop();},timeoutMs);
          pending.set(id,{resolve,reject,timer});child.stdout.resume();
          try {write({id,method,params});}catch(error){pending.delete(id);clearTimeout(timer);reject(error);}
        });
      },
    });
  } catch(error) {
    requestStop();
    try {await stop();} catch(closeError) {
      throw new AggregateError([error,closeError], 'Codex admission failed and process closure remains unconfirmed.');
    }
    throw error;
  }
}
