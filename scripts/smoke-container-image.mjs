#!/usr/bin/env node
// Container smoke (#1408). Starts a built FLUJO image the size of a small cloud machine (1 CPU,
// 2 GB), checks that it ships the declared Node version from the recorded official base, that its
// own health check turns healthy, that its published port answers and that it hands out its
// signed fleet card (GET /api/fleet/protocol/card, what another machine reads before linking). Then
// scripts/container-smoke/inside.mjs runs, inside the container, a first chat and the voice-app
// check (Claude subscription model through the bundled Claude Code and one MCP tool, held to fixed
// limits) against local stand-ins. Then the container is killed in the middle of an
// answer and started again: every finished turn must still be there and that chat must go on. Then it is killed
// ten times at different moments of its start and must open each time. What belongs to the person at this computer works
// through the passed-on port, and is refused to a second container and to a foreign page. Finally a second container starts the way a
// plain `docker run` or `docker compose` user starts it (no sealing secret, no key store, the empty
// folders docker-compose.yml mounts): its Fleet must work and say that its keys have basic protection. No account, key or outside service
// is used beyond the registry the image was built from.
//
// Usage: node scripts/smoke-container-image.mjs --image <image id or reference> [--report <file>] [--keep]
import { spawn } from 'node:child_process';
import { createHash, createPublicKey, randomBytes, randomUUID, verify } from 'node:crypto';
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { RESULT_PREFIX, STAND_IN_PORTS, TRACE_FILE, describeVoiceLimits, median } from './container-smoke/inside.mjs';
import { askAsOwner, makeAgentWithMemory } from './container-smoke/owner.mjs';
import { delay, unusedPort } from './packaged-acceptance/targets.mjs';
import { assertContainerBaseIndex, containerBaseRecord, shippedNodeRuntimes } from './verify-ci-node.mjs';
import { UNCOUNTED_CONTAINER } from './uncounted-instance.mjs';

export const USAGE = 'Usage: node scripts/smoke-container-image.mjs --image <image id or reference> [--report <file>] [--keep]';
/** The voice app's test machine: 1 performance vCPU, 2 GB. */
export const MACHINE = Object.freeze({ cpus: '1', memory: '2g' });
const LABEL = 'io.flujo.container-smoke';
const HEALTH_DEADLINE_MS = 5 * 60_000;
const HARD_STOPS = 10;

export function parseOptions(argv) {
  const { values } = parseArgs({ args: argv, strict: true, allowPositionals: false, options: {
    image: { type: 'string' }, report: { type: 'string' }, keep: { type: 'boolean' }, help: { type: 'boolean' },
  } });
  if (values.help) return { help: true };
  if (!values.image || !/^[\w./:@-]+$/.test(values.image)) throw new Error(`--image needs an image id or reference.\n${USAGE}`);
  if (values.report !== undefined && !path.isAbsolute(values.report)) throw new Error(`--report needs an absolute path.\n${USAGE}`);
  return { image: values.image, report: values.report, keep: Boolean(values.keep) };
}

/** The folders docker-compose.yml keeps, each as an empty one of Docker's own that goes away with its container. */
export function mountedFolders(compose) {
  const folders = [...compose.matchAll(/^ +- [\w-]+:(\/app\/data\S*)$/gm)].map(([, folder]) => folder);
  if (folders.length === 0) throw new Error('docker-compose.yml keeps no folder of /app/data.');
  return folders.flatMap((folder) => ['--volume', folder]);
}

/**
 * Run docker and keep its exit code and output; the caller decides what a failure means. `until` ends the wait as soon
 * as the output says enough, while the command goes on.
 */
export function docker(args, { timeoutMs = 120_000, spawnProcess = spawn, until } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawnProcess('docker', args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = ''; let stderr = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.stdout.on('data', (bytes) => {
      stdout = (stdout + bytes).slice(-4 * 1024 * 1024);
      if (until?.(stdout)) resolve({ code: 0, stdout, stderr });
    });
    child.stderr.on('data', (bytes) => { stderr = (stderr + bytes).slice(-64 * 1024); });
    child.once('error', (error) => { clearTimeout(timer); reject(error); });
    child.once('close', (code, signal) => { clearTimeout(timer); resolve({ code: code ?? signal, stdout, stderr }); });
  });
}

async function dockerOk(args, options) {
  const result = await docker(args, options);
  if (result.code !== 0) throw new Error(`docker ${args.slice(0, 2).join(' ')} exited with ${result.code}: ${result.stderr.trim().slice(-2000)}`);
  return result.stdout.trim();
}

/** The last result line `inside.mjs` printed. */
export function readPhaseResult(stdout) {
  const line = stdout.split(/\r?\n/).filter((item) => item.startsWith(RESULT_PREFIX)).at(-1);
  if (!line) return undefined;
  return JSON.parse(line.slice(RESULT_PREFIX.length));
}

const REGISTRIES = Object.freeze([
  { name: 'mirror.gcr.io', manifest: (digest) => `https://mirror.gcr.io/v2/library/node/manifests/${digest}` },
  { name: 'Docker Hub', token: 'https://auth.docker.io/token?service=registry.docker.io&scope=repository:library/node:pull',
    manifest: (digest) => `https://registry-1.docker.io/v2/library/node/manifests/${digest}` },
]);

/** Fetch the pinned base index from the registry and check it against the recorded observation. */
export async function checkContainerBase({ fetchImpl = fetch, pause = delay, record = containerBaseRecord() } = {}) {
  const failures = [];
  for (const registry of REGISTRIES) {
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const headers = { accept: `${record.mediaType}, application/vnd.docker.distribution.manifest.list.v2+json` };
        if (registry.token) {
          const token = await fetchImpl(registry.token, { signal: AbortSignal.timeout(30_000) }).then((response) => response.json());
          headers.authorization = `Bearer ${token.token}`;
        }
        const response = await fetchImpl(registry.manifest(record.digest), { headers, signal: AbortSignal.timeout(30_000) });
        if (!response.ok) throw new Error(`answered ${response.status}`);
        const amd64 = assertContainerBaseIndex(Buffer.from(await response.arrayBuffer()), record);
        return { reference: record.reference, registry: registry.name, linuxAmd64: amd64 };
      } catch (error) {
        if (/pinned container base/.test(error.message)) throw error;
        failures.push(`${registry.name}: ${error.message}`);
        if (attempt < 3) await pause(attempt * 2_000);
      }
    }
  }
  throw new Error(`The pinned container base could not be read from any registry: ${failures.join('; ')}`);
}

async function containerState(name) {
  const result = await docker(['inspect', '--format', '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}', name]);
  const [status = 'missing', health = 'none'] = result.code === 0 ? result.stdout.trim().split(' ') : [];
  return { status, health };
}

/** Wait for the image's own HEALTHCHECK to report healthy; a stopped container fails at once. */
async function waitHealthy(name, logs) {
  const started = performance.now();
  for (;;) {
    const state = await containerState(name);
    if (state.health === 'healthy') return Math.round(performance.now() - started);
    if (state.status !== 'running') throw new Error(`The container stopped (${state.status}) before it was healthy.\n${await logs()}`);
    if (state.health === 'none') throw new Error('The image has no health check.');
    if (performance.now() - started > HEALTH_DEADLINE_MS) {
      throw new Error(`The health check did not pass within ${HEALTH_DEADLINE_MS / 60_000} minutes (${state.health}).\n${await logs()}`);
    }
    await delay(2_000);
  }
}

/** How long FLUJO takes until its workspace is open. */
async function waitOpen(port, logs) {
  const started = performance.now();
  for (;;) {
    try {
      await publishedPortAnswers(port);
      return Math.round(performance.now() - started);
    } catch (error) {
      if (performance.now() - started > HEALTH_DEADLINE_MS) throw new Error(`${error.message}\n${await logs()}`);
      await delay(100);
    }
  }
}

async function publishedPortAnswers(port) {
  const response = await fetch(`http://127.0.0.1:${port}/api/cwd`, { redirect: 'error', signal: AbortSignal.timeout(15_000) });
  const body = await response.json().catch(() => undefined);
  if (response.status !== 200 || body?.success !== true) throw new Error(`The published port answered ${response.status} on /api/cwd.`);
}

/** Sorted keys, no spaces: the bytes a fleet card is signed over (`canonicalJson` in services/fleet/encoding.ts). */
function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => (item === undefined ? 'null' : canonicalJson(item))).join(',')}]`;
  const entries = Object.entries(value).filter(([, item]) => item !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(',')}}`;
}

function base32(bytes) {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';
  let bits = 0; let value = 0; let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) { out += alphabet[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  return bits > 0 ? out + alphabet[(value << (5 - bits)) & 31] : out;
}

/** Why a fleet card answer is not a card this machine signed, or null when it is. */
export function fleetCardProblem(body) {
  const card = body?.card;
  if (!card || typeof card !== 'object' || typeof body.signature !== 'string') return 'it is not a signed card';
  if (card.protocol !== 1 || typeof card.publicKey !== 'string' || !Array.isArray(card.addresses)) return 'the card misses its protocol, key or addresses';
  const key = Buffer.from(card.publicKey, 'base64url');
  if (card.machineId !== `m_${base32(createHash('sha256').update(key).digest()).slice(0, 26)}`) return 'its machine id does not belong to its key';
  try {
    const publicKey = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: card.publicKey }, format: 'jwk' });
    if (verify(null, Buffer.from(canonicalJson(card), 'utf8'), publicKey, Buffer.from(body.signature, 'base64url'))) return null;
  } catch (error) {
    return `its key cannot be read (${error.message})`;
  }
  return 'its signature does not match the card';
}

/**
 * The sealing secret Fleet gives every cloud machine it makes (docs/features/fleet.md), so the smoke check runs the
 * image the way Fleet starts it. Without it (or a system key or FLUJO_ENCRYPTION_SECRET_FILE) the image keeps its
 * fleet key with basic protection and its Fleet page says so.
 */
export function fleetSealEnv() {
  return ['--env', `FLUJO_FLEET_SEAL_SECRET=${randomBytes(32).toString('base64url')}`];
}

/** Reads, inside a container, the fleet card and the Fleet overview the way the page reads them. */
const READ_FLEET = `Promise.all(['/api/fleet/protocol/card', '/api/fleet'].map((route) => fetch('http://127.0.0.1:4200' + route)
  .then(async (response) => ({ status: response.status, body: await response.json().catch(() => null) }))))
  .then(([card, overview]) => console.log(JSON.stringify({ card, overview })), (error) => console.log(JSON.stringify({ error: String(error) })));`;

/**
 * Why a container started without a sealing secret or key store does not run Fleet the way #1936 and #1937 need, or
 * null when it does: it hands out a signed card, its Fleet overview opens, and it says its keys have basic protection.
 */
export function plainFleetProblem(answer) {
  if (!answer || answer.error) return `Fleet could not be read inside the container (${answer?.error ?? 'no answer'})`;
  const { card, overview } = answer;
  if (card?.status !== 200) return `its fleet card answered ${card?.status} ${JSON.stringify(card?.body ?? null).slice(0, 500)}`;
  const cardProblem = fleetCardProblem(card.body);
  if (cardProblem) return `its fleet card is wrong: ${cardProblem}`;
  if (overview?.status !== 200) return `its Fleet page cannot open: it answered ${overview?.status} ${JSON.stringify(overview?.body ?? null).slice(0, 500)}`;
  if (overview.body?.thisMachine?.machineId !== card.body.card.machineId) return 'its Fleet page shows another machine than its card';
  const secrets = overview.body?.secrets;
  if (secrets?.protection !== 'basic' || secrets.problem) return `its Fleet page does not say that its keys have basic protection (${JSON.stringify(secrets ?? null)})`;
  return null;
}

/** The image hands out the signed fleet card another machine reads before it links. */
export async function fleetCardAnswers(port, { fetchImpl = fetch } = {}) {
  const response = await fetchImpl(`http://127.0.0.1:${port}/api/fleet/protocol/card`, { redirect: 'error', signal: AbortSignal.timeout(15_000) });
  const body = await response.json().catch(() => undefined);
  const problem = response.status === 200 ? fleetCardProblem(body) : `it answered ${response.status}${body ? ` ${JSON.stringify(body).slice(0, 500)}` : ''}`;
  if (problem) throw new Error(`The fleet card on /api/fleet/protocol/card is missing: ${problem}.`);
  return { machineId: body.card.machineId };
}

const fmt = (value) => (value === undefined ? '-' : String(value));

/** A short Markdown summary of the report, for the log and the CI job summary. */
export function summarize(report) {
  const lines = [`## Container smoke: ${report.result}`, '',
    `Image ${report.imageId ?? report.image}, Node ${report.node ?? '?'}, ${MACHINE.cpus} CPU, ${MACHINE.memory} memory.`, ''];
  for (const check of report.checks) lines.push(`- ${check.result === 'passed' ? 'PASS' : 'FAIL'} ${check.title}${check.error ? `: ${check.error.split('\n')[0]}` : ''}`);
  const voice = report.phases?.voice;
  if (voice?.scenarios) {
    lines.push('', 'Voice check (Claude subscription model through the bundled Claude Code, stand-in model service; ms, median of runs 2 and later):', '',
      '| turn | first run | later runs | until the model request | ready Claude process taken | MCP list requests | conversation saves |',
      '|---|---:|---:|---:|---:|---:|---:|');
    for (const scenario of ['direct', 'tool', 'continue']) {
      const runs = voice.scenarios[scenario]?.runs ?? [];
      const later = runs.slice(1);
      lines.push(`| ${scenario} | ${fmt(runs[0]?.totalMs)} | ${fmt(median(later.map((run) => run.totalMs)))} | `
        + `${fmt(median(later.map((run) => run.beforeModelMs)))} | ${later.filter((run) => run.claimed).length} of ${later.length} | `
        + `${fmt(median(later.map((run) => run.mcpLists)))} | ${fmt(median(later.map((run) => run.saves)))} |`);
    }
    if (voice.limits) lines.push('', `Limits: ${describeVoiceLimits(voice.limits)}.`);
  }
  return `${lines.join('\n')}\n`;
}

export async function main(argv = process.argv.slice(2)) {
  const options = parseOptions(argv);
  if (options.help) { console.log(USAGE); return 0; }
  const name = `flujo-container-smoke-${randomUUID().slice(0, 8)}`;
  const report = { schemaVersion: 1, kind: 'flujo-container-smoke', image: options.image, machine: MACHINE,
    startedAt: new Date().toISOString(), checks: [], phases: {}, result: 'failed' };
  let created = false;
  const logs = async () => (created ? (await docker(['logs', '--tail', '150', name])).stdout.slice(-12_000) : '');
  const check = async (title, operation) => {
    const entry = { title, result: 'failed' };
    report.checks.push(entry);
    const started = performance.now();
    try {
      const details = await operation();
      if (details !== undefined) entry.details = details;
      entry.result = 'passed';
    } catch (error) {
      entry.error = error.message;
      throw error;
    } finally {
      entry.seconds = Math.round((performance.now() - started) / 100) / 10;
      console.log(`${entry.result === 'passed' ? 'PASS' : 'FAIL'}  ${title} (${entry.seconds} s)`);
    }
  };
  const phase = (title, phaseName, state) => check(title, async () => {
    const result = await docker(['exec', name, 'node', 'scripts/container-smoke/inside.mjs', phaseName, ...(state ? [JSON.stringify(state)] : [])],
      { timeoutMs: 20 * 60_000 });
    const parsed = readPhaseResult(result.stdout);
    if (!parsed?.ok) {
      throw new Error(`${parsed?.error ?? `inside.mjs ${phaseName} exited with ${result.code} without a result: ${result.stderr.slice(-2000)}`}\n${await logs()}`);
    }
    report.phases[phaseName] = parsed;
    return parsed.checks;
  });
  try {
    const { container } = shippedNodeRuntimes();
    report.imageId = await dockerOk(['image', 'inspect', '--format', '{{.Id}}', options.image]);
    await check(`The image runs the shipped Node ${container}`, async () => {
      report.node = await dockerOk(['run', '--rm', '--network', 'none', '--entrypoint', 'node', report.imageId, '--version']);
      if (report.node !== `v${container}`) throw new Error(`The image runs Node ${report.node}, not the shipped ${container}.`);
    });
    await check('The pinned base is the recorded official node image', () => checkContainerBase());
    const port = await unusedPort();
    await check(`The container starts on ${MACHINE.cpus} CPU and ${MACHINE.memory} and its health check passes`, async () => {
      await dockerOk(['run', '--detach', '--name', name, '--label', `${LABEL}=1`, '--cpus', MACHINE.cpus, '--memory', MACHINE.memory,
        '--publish', `127.0.0.1:${port}:4200`, '--env', `FLUJO_PORT_ON_THIS_COMPUTER=127.0.0.1:${port}`,
        // Claude Code sends its model requests to the stand-in; the subscription token stays a placeholder.
        '--env', `ANTHROPIC_BASE_URL=http://127.0.0.1:${STAND_IN_PORTS.anthropic}`, '--env', 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1',
        '--env', 'DISABLE_AUTOUPDATER=1', '--env', `FLUJO_TURN_TRACE_FILE=${TRACE_FILE}`, ...fleetSealEnv(), ...UNCOUNTED_CONTAINER, report.imageId]);
      created = true;
      return { healthyAfterMs: await waitHealthy(name, logs) };
    });
    await check('The published port answers', () => publishedPortAnswers(port));
    await check('The image hands out its signed fleet card', () => fleetCardAnswers(port));
    await phase('A first chat answers through a flow and directly', 'first-chat');
    await check('The person at this computer chats and meets with an agent with memory, sees Machines and backs agents up; nobody else does', async () => {
      const address = `http://127.0.0.1:${port}`;
      const agent = await makeAgentWithMemory(address);
      const owner = await askAsOwner(address, agent, { origin: address, 'sec-fetch-site': 'same-origin' });
      const refusedToOwner = Object.entries(owner).filter(([, answer]) => typeof answer !== 'number');
      if (refusedToOwner.length) throw new Error(`The person at this computer was refused: ${JSON.stringify(refusedToOwner)}\n${await logs()}`);
      const inside = await dockerOk(['inspect', '--format', '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{.Gateway}}{{end}}', name]);
      const [ownAddress, gateway] = inside.split(' ');
      const neighbour = async (headers) => {
        const result = await docker(['run', '--rm', '--label', `${LABEL}=1`, '--entrypoint', 'node', report.imageId, 'scripts/container-smoke/owner.mjs',
          `http://${ownAddress}:4200`, agent, JSON.stringify({ host: `127.0.0.1:${port}`, ...headers })]);
        const parsed = readPhaseResult(result.stdout);
        if (!parsed?.ok) throw new Error(`The second container could not ask: ${parsed?.error ?? result.stderr.slice(-2000)}`);
        return parsed.answers;
      };
      const strangers = {
        'a second container': await neighbour({}),
        'a second container that says it is the gateway': await neighbour({ 'x-forwarded-for': gateway }),
        'a foreign page': await askAsOwner(address, agent, { origin: 'https://example.com', 'sec-fetch-site': 'cross-site' }),
        'a page of another program on this computer': await askAsOwner(address, agent, { origin: 'http://127.0.0.1:3000', 'sec-fetch-site': 'same-site' }),
      };
      const letIn = Object.entries(strangers).flatMap(([who, answers]) => Object.entries(answers)
        .filter(([, answer]) => !/^40[34] /.test(String(answer))).map(([what, answer]) => `${who}: ${what} (${answer})`));
      if (letIn.length) throw new Error(`Strangers were not refused: ${letIn.join('; ')}`);
      return { owner, strangers };
    });
    await phase('The voice check answers within its fixed limits', 'voice');
    await check('A hard stop during an answer and a new start keep every finished turn, and the chat goes on', async () => {
      const cut = report.phases.voice.conversations[0].id;
      const half = await docker(['exec', name, 'node', 'scripts/container-smoke/inside.mjs', 'half', JSON.stringify({ conversationId: cut })],
        { until: (stdout) => readPhaseResult(stdout) });
      if (!readPhaseResult(half.stdout)?.ok) throw new Error(`No answer was on its way: ${half.stdout.slice(-500)} ${half.stderr.slice(-2000)}\n${await logs()}`);
      await dockerOk(['kill', name]);
      await dockerOk(['start', name]);
      const healthyAfterMs = await waitHealthy(name, logs);
      const conversations = ['first-chat', 'voice'].flatMap((key) => report.phases[key]?.conversations ?? []);
      const result = await docker(['exec', name, 'node', 'scripts/container-smoke/inside.mjs', 'verify', JSON.stringify({ conversations, cut })],
        { timeoutMs: 10 * 60_000 });
      const parsed = readPhaseResult(result.stdout);
      if (!parsed?.ok) throw new Error(`${parsed?.error ?? `verify exited with ${result.code}: ${result.stderr.slice(-2000)}`}\n${await logs()}`);
      report.phases.verify = parsed;
      return { healthyAfterMs, checks: parsed.checks };
    });
    await check(`${HARD_STOPS} hard stops at different moments of the start, and FLUJO opens after each`, async () => {
      await dockerOk(['kill', name]);
      await dockerOk(['start', name]);
      const opensAfterMs = await waitOpen(port, logs);
      const openedAfterMs = [];
      for (let stop = 1; stop <= HARD_STOPS; stop++) {
        await dockerOk(['kill', name]);
        await dockerOk(['start', name]);
        await delay(opensAfterMs * stop / HARD_STOPS);
        await dockerOk(['kill', name]);
        await dockerOk(['start', name]);
        openedAfterMs.push(await waitOpen(port, logs));
      }
      return { opensAfterMs, openedAfterMs };
    });
    await check('A plain container without a sealing secret runs Fleet, says its keys have basic protection, and ends by itself when Docker stops it', async () => {
      const plain = `${name}-plain`;
      const plainLogs = async () => (await docker(['logs', '--tail', '150', plain])).stdout.slice(-12_000);
      try {
        await dockerOk(['run', '--detach', '--name', plain, '--label', `${LABEL}=1`, '--cpus', MACHINE.cpus, '--memory', MACHINE.memory,
          ...mountedFolders(await readFile(new URL('../docker-compose.yml', import.meta.url), 'utf8')),
          '--env', 'DISABLE_AUTOUPDATER=1', ...UNCOUNTED_CONTAINER, report.imageId]);
        const healthyAfterMs = await waitHealthy(plain, plainLogs);
        const result = await docker(['exec', plain, 'node', '-e', READ_FLEET], { timeoutMs: 60_000 });
        let answer = null;
        try { answer = JSON.parse(result.stdout.trim().split('\n').at(-1) ?? ''); } catch { answer = { error: result.stderr.slice(-2000) || result.stdout.slice(-2000) }; }
        const problem = plainFleetProblem(answer);
        if (problem) throw new Error(`A container started without FLUJO_FLEET_SEAL_SECRET: ${problem}.\n${await plainLogs()}`);
        const stopped = Date.now();
        await dockerOk(['stop', '--time', '30', plain]);
        const exitCode = await dockerOk(['inspect', '--format', '{{.State.ExitCode}}', plain]);
        if (exitCode === '137') throw new Error(`FLUJO did not end by itself within the 30 seconds docker-compose.yml gives it.\n${await plainLogs()}`);
        return { healthyAfterMs, secrets: answer.overview.body.secrets, endedAfterMs: Date.now() - stopped };
      } finally {
        await docker(['rm', '--force', '--volumes', plain]);
      }
    });
    report.result = 'passed';
  } catch (error) {
    report.failure = error.message;
  } finally {
    if (created && !options.keep) {
      const removed = await docker(['rm', '--force', name]);
      if (removed.code !== 0) report.cleanup = `Could not remove container ${name}: ${removed.stderr.trim()}`;
    } else if (created) {
      console.log(`Kept container ${name}.`);
    }
    report.completedAt = new Date().toISOString();
    if (options.report) {
      await mkdir(path.dirname(options.report), { recursive: true });
      await writeFile(options.report, `${JSON.stringify(report, null, 2)}\n`);
    }
  }
  const summary = summarize(report);
  console.log(`\n${summary}`);
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, summary).catch(() => undefined);
  if (report.result !== 'passed') {
    console.error(`Container smoke failed: ${report.failure}`);
    return 1;
  }
  return 0;
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  main().then((code) => { process.exitCode = code; }, (error) => { console.error(error.message); process.exitCode = 1; });
}
