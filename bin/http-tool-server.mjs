#!/usr/bin/env node
// Runs a tool server that is started on this computer but answers over HTTP, and speaks stdio for it.
// FLUJO sees an ordinary stdio server: starting, stopping, approvals and restarts are the same for both kinds,
// and when FLUJO ends in any way, the input closes and the server ends with everything it started.
//
//   node bin/http-tool-server.mjs '{"url":"http://127.0.0.1:${port}/mcp","type":"streamable"}' <command> [args...]
//
// ${port} in the address, the arguments and the environment is a port of its own, chosen on every start.
// ${env:NAME} in the address, the headers and the arguments is a variable of the environment. A header whose
// variable is empty is not sent.
import { randomBytes } from 'node:crypto';
import { connect, createServer } from 'node:net';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { SSEClientTransport, SseError, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import spawn from 'cross-spawn';
import { Agent, fetch as undiciFetch } from 'undici';
import { ProcessTree, signalProgram } from './process-tree.mjs';

/** Shorter than the time FLUJO gives a server to end by itself. */
const END_GRACE_MS = 1000;
const LOOK_AGAIN_MS = 200;
const HELD_OPEN_MS = 2000;
const ENVIRONMENT = /\$\{env:([^}]+)\}/g;

/** Node's own fetch gives up after five minutes without a byte. A tool may work for hours before it answers. */
const patient = new Agent({ headersTimeout: 0, bodyTimeout: 0 });
const patientFetch = (url, init) => undiciFetch(url, { ...init, dispatcher: patient });

const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const say = (text) => process.stderr.write(`${text}\n`);

export function fillIn(text, port, env) {
  return text.replace(/\$\{port\}/g, String(port)).replace(ENVIRONMENT, (_match, name) => env[name] ?? '');
}

export function isThisComputer(hostname) {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  return host === 'localhost' || host === '::1' || /^127(\.\d{1,3}){3}$/.test(host);
}

/** `docker run` leaves its container behind when it is ended the hard way, so the container gets a name to remove it by. */
export function withContainerName(command, args) {
  const program = path.basename(command).toLowerCase().replace(/\.(exe|cmd)$/, '');
  if ((program !== 'docker' && program !== 'podman') || args[0] !== 'run') return { args };
  const given = args.findIndex((arg) => arg === '--name' || arg.startsWith('--name='));
  if (given >= 0) return { args, container: args[given] === '--name' ? args[given + 1] : args[given].slice('--name='.length) };
  const container = `flujo-${randomBytes(6).toString('hex')}`;
  return { args: ['run', '--name', container, ...args.slice(1)], container };
}

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

function somethingAnswers(url) {
  return new Promise((resolve) => {
    const socket = connect({ host: url.hostname.replace(/^\[|\]$/g, ''), port: Number(url.port) || (url.protocol === 'https:' ? 443 : 80) });
    socket.once('connect', () => { socket.destroy(); resolve(true); });
    socket.once('error', () => resolve(false));
  });
}

/**
 * Any answer says the server is up, except a gateway error: that comes from whatever stands before it. So does a
 * connection it keeps open, because some servers hold back their answer until they have something to tell.
 */
async function isUp(url, headers) {
  const stop = new AbortController();
  try {
    const response = await Promise.race([
      fetch(url, { headers: { accept: 'text/event-stream', ...headers }, signal: stop.signal }),
      pause(HELD_OPEN_MS),
    ]);
    return !response || ![502, 503, 504].includes(response.status);
  } catch {
    return false;
  } finally {
    stop.abort();
  }
}

async function main(endpointText, command, givenArgs) {
  const endpoint = JSON.parse(endpointText);
  const port = await freePort();
  const env = {};
  for (const [name, value] of Object.entries(process.env)) if (value !== undefined) env[name] = value.replace(/\$\{port\}/g, String(port));
  const url = new URL(fillIn(endpoint.url, port, env));
  if (!isThisComputer(url.hostname)) throw new Error(`The address ${url.host} is not on this computer.`);
  const headers = Object.fromEntries(Object.entries(endpoint.headers ?? {})
    .filter(([, value]) => [...value.matchAll(ENVIRONMENT)].every(([, name]) => env[name]))
    .map(([name, value]) => [name, fillIn(value, port, env)]));
  const { args, container } = withContainerName(command, givenArgs.map((arg) => fillIn(arg, port, env)));
  let child;
  let tree;
  let transport;
  let ending = false;

  const end = async (code) => {
    if (ending) return;
    ending = true;
    if (container) {
      spawn(command, ['rm', '-f', container], { stdio: 'ignore', detached: true, windowsHide: true, env }).on('error', () => {}).unref();
    }
    if (child?.pid) {
      const running = child.exitCode === null && child.signalCode === null;
      if (process.platform !== 'win32') {
        for (const { pid } of await tree.look()) signalProgram(pid, 'SIGTERM');
        if (running) await Promise.race([new Promise((resolve) => { child.once('exit', resolve); }), pause(END_GRACE_MS)]);
      }
      await tree.kill();
    }
    process.stderr.write('', () => process.exit(code));
  };

  const input = createInterface({ input: process.stdin });
  input.once('close', () => { void end(0); });
  process.once('SIGTERM', () => { void end(0); });
  process.once('SIGINT', () => { void end(0); });
  const early = [];
  let take = (line) => { early.push(line); };
  input.on('line', (line) => { if (line.trim()) take(line); });

  if (Number(url.port) !== port && await somethingAnswers(url)) {
    say(`Another program uses the address ${url.host}. This app always uses that address and starts as soon as it is free.`);
    while (await somethingAnswers(url)) await pause(LOOK_AGAIN_MS);
  }
  if (ending) return;

  const startedAt = Date.now();
  child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env });
  if (child.pid) tree = new ProcessTree(child.pid, { startedAt });
  child.once('exit', () => { tree?.rootHasEnded(); });
  child.stdout.pipe(process.stderr, { end: false });
  child.stderr.pipe(process.stderr, { end: false });
  child.stdin.on('error', () => {});
  child.once('error', (error) => { say(`${command} could not start: ${error.message}`); void end(1); });
  child.once('close', (code, signal) => {
    if (!ending) say(`${command} ended (${signal ?? `code ${code}`}).`);
    void end(code || 1);
  });

  while (!await isUp(url, headers)) await pause(LOOK_AGAIN_MS);
  await tree?.look();

  const answer = (message) => { process.stdout.write(`${JSON.stringify(message)}\n`); };
  const open = new Map();
  let initializeId;

  const options = { requestInit: { headers }, fetch: patientFetch };
  transport = endpoint.type === 'sse' ? new SSEClientTransport(url, options) : new StreamableHTTPClientTransport(url, options);
  transport.onmessage = (message) => {
    if ('id' in message && message.id !== undefined && !('method' in message)) {
      open.delete(message.id);
      if (message.id === initializeId && 'result' in message && typeof message.result.protocolVersion === 'string') {
        transport.setProtocolVersion(message.result.protocolVersion);
      }
    }
    answer(message);
  };
  // The older kind keeps its session in one stream. A new stream is a new session that nobody has introduced itself
  // to, so FLUJO starts the app again instead.
  transport.onerror = (error) => {
    if (ending) return;
    say(error.message);
    if (error instanceof SseError) void end(1);
  };
  if (endpoint.type === 'sse') transport.onclose = () => { void end(1); };
  try {
    await transport.start();
  } catch (error) {
    if (!ending) say(error.message);
    await end(1);
    return;
  }

  take = (line) => {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    const { id, method } = message;
    const isRequest = method !== undefined && id !== undefined;
    if (method === 'initialize') initializeId = id;
    const fail = (reason) => {
      if (open.delete(id)) answer({ jsonrpc: '2.0', id, error: { code: -32000, message: reason } });
    };
    const request = new AbortController();
    if (isRequest) open.set(id, request);
    transport.send(message, isRequest ? { requestSignal: request.signal, onRequestStreamEnd: () => fail('The app closed the connection without an answer.') } : {})
      .catch((error) => { if (isRequest) fail(error instanceof Error ? error.message : String(error)); })
      .finally(() => {
        const cancelled = method === 'notifications/cancelled' ? message.params?.requestId : undefined;
        const stopped = open.get(cancelled);
        if (stopped) { open.delete(cancelled); stopped.abort(); }
      });
  };
  for (const line of early.splice(0)) take(line);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [endpoint, command, ...args] = process.argv.slice(2);
  main(endpoint, command, args).catch((error) => {
    say(error.message);
    process.exit(1);
  });
}
