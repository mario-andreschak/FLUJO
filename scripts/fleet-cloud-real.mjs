#!/usr/bin/env node
// Real cloud check of Fleet (#1893). It SPENDS REAL MONEY at RunPod and Modal and uses real AI logins, so it is
// opt-in and never run by CI. A throwaway FLUJO on this computer (L) gets a Claude model and the Codex model (and,
// only with `--agy`, an Antigravity model) from a data folder of the person's own (`--seed-from`, the entries stay
// encrypted), links a
// RunPod account and the Modal login of this computer, and makes two cloud FLUJOs from the official image of this
// version: `runpod-claude` (RunPod, with a GPU, its own disk) with the Claude model copied to it, and `modal-codex`
// (Modal, small) with the Codex login and model copied to it. Then the built-in FLUJO agent on L, running on Claude
// (or agy with `--agy`), is asked in one chat message to list the machines, start a team on each (lead, builder, reviewer) with a small
// real programming task, follow both until they finish and report. Every machine step, the chat, the teams' final
// answers, screenshots of the Fleet page, costs and timings are kept in `--out`. Cleanup always runs: both machines
// are put to sleep and deleted through Fleet, RunPod and Modal are checked for leftovers, the Codex login is copied
// back to ~/.codex/auth.json when it was refreshed during the check, L is stopped and its data folder removed.
//
//   node scripts/fleet-cloud-real.mjs run --out <folder> --seed-from <FLUJO data folder> --runpod-key-file <file>
//        --claude <model id> --codex <model id> [--agy <model id>] [--max-runpod-usd 1.5] [--max-modal-usd 2]
//        [--work-minutes 120] [--image-wait-minutes 0] [--runpod-size gpu] [--capacity-wait-minutes 30]
//   node scripts/fleet-cloud-real.mjs start-l|machines|prepare|work|teams-api|proof|cleanup|status --out <folder> [same options]
//
// `run` does start-l (free: L, its agent and the accounts), machines (only once the image exists), work (agy), teams-api only when agy started no team, proof, and cleanup at the end whatever
// happened. The single steps share `<out>/state.json`, so a failed step can be looked at and the rest run by hand;
// `cleanup` is safe to run more than once. Needs a production build (node scripts/run-next-build.mjs) and, for
// the screenshots, FLUJO_DRIVE_CHROMIUM (an installed Chromium; this script never downloads browsers).
import { spawn, spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile, appendFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { closeSharingNoticeWhenShown, freePort, gotoWithRetry, loadChromium, settle } from './flujo-drive.mjs';
import { oneLine, pathOn } from './fleet-proof.mjs';
import { seedCredentials } from './harness-eval/run.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VERSION = releaseVersion(JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version);
const IMAGE_REPO = 'mario-andreschak/flujo';
const OWNER_WRITE = { 'content-type': 'application/json', 'x-flujo-owner-action': '1' };
const WORKSPACE = 'default-workspace';
const RUNPOD_API = 'https://api.runpod.io';
const RUNPOD_NAME = 'runpod-claude';
const MODAL_NAME = 'modal-codex';
const MODAL_APP = 'flujo-fleet';
const CLAUDE_NAME = 'claude-haiku-5-5';
const CLAUDE_DISPLAY = 'Claude Haiku 5.5';
const IDLE_MINUTES = 15;
const DESKTOP = { width: 1440, height: 900 };

export const USAGE = `Usage: node scripts/fleet-cloud-real.mjs <run|start-l|machines|prepare|work|teams-api|proof|cleanup|status> --out <folder> [options]

THIS SPENDS REAL MONEY: it makes a RunPod GPU machine and a Modal machine with the official FLUJO ${VERSION} image and
runs real AI models (agy with a Gemini key, Claude, Codex) on them. Opt-in only; CI never runs it.

  --out FOLDER            proof, logs and state (keep it outside the repository)
  --seed-from FOLDER      a FLUJO data folder without a password (or with its key kept by the system) holding the models
  --claude ID             model entry with a Claude setup-token (renamed ${CLAUDE_NAME} here; Haiku only)
  --agy ID                optional Antigravity model entry; drives the chat when given (only with the person's own
                          agy sign-in on this computer), else the --claude model drives it
  --codex ID              Codex model entry that uses the ChatGPT login (~/.codex/auth.json)
  --runpod-key-file FILE  RunPod API key (read from the file, never printed)
  --max-runpod-usd N      stop the work when the RunPod machine would cost more (default 1.5)
  --max-modal-usd N       stop the work when the Modal machine would cost more (default 2)
  --work-minutes N        stop following the teams after this long (default 120)
  --image-wait-minutes N  wait this long for the image ghcr.io/${IMAGE_REPO}:${VERSION} to appear (default 0)
  --runpod-size ID        Fleet size of the RunPod machine (default gpu, an RTX 2000 Ada; another size only when RunPod has none)
  --capacity-wait-minutes N  ask again every 2 minutes while a provider has no free machine of the size (default 30)
  --fallback-driver claude  when agy starts no team, give the same chat to the built-in agent on the --claude model

Cleanup (also "run" after a failure): both machines sleep, then are deleted through Fleet; RunPod and Modal are
checked for leftovers; a refreshed Codex login goes back to ~/.codex/auth.json; L is stopped and its data removed.`;

// ---------- options, state, logging ----------

/** A release version such as 3.51.2, the only thing package.json may add to the image address at ghcr.io. */
function releaseVersion(value) {
  if (typeof value !== 'string' || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?$/.test(value)) throw new Error(`package.json has no release version (${String(value).slice(0, 40)})`);
  return value;
}

/** A port on this computer; L is only ever called at 127.0.0.1. */
function localPort(value) {
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error(`${String(value).slice(0, 40)} is not a port`);
  return port;
}

/** A proof file name made only of letters, digits, '.', '_' and '-', so a name from an answer stays inside --out. */
const proofName = (name) => String(name).replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[.-]+/, '').slice(0, 120) || 'unnamed';

function parseOptions(argv) {
  const [command, ...rest] = argv;
  const options = { command };
  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index];
    if (!arg.startsWith('--')) throw new Error(`Unexpected argument ${arg}`);
    const name = arg.slice(2);
    if (name === 'help') { options.help = true; continue; }
    options[name] = rest[index + 1];
    index += 1;
  }
  return options;
}

const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

class Check {
  constructor(out) {
    this.out = out;
    this.stateFile = path.join(out, 'state.json');
    this.logFile = path.join(out, 'check.log');
    this.state = existsSync(this.stateFile) ? JSON.parse(readFileSync(this.stateFile, 'utf8')) : { results: [], timings: {} };
  }

  async log(line) {
    const text = `${new Date().toISOString()}  ${oneLine(line)}`;
    console.log(text);
    await appendFile(this.logFile, `${text}\n`);
  }

  async result(name, ok, detail = '') {
    this.state.results = (this.state.results ?? []).filter((entry) => entry.name !== name);
    this.state.results.push({ name, ok: Boolean(ok), detail: String(detail).slice(0, 2000), at: new Date().toISOString() });
    await this.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${String(detail).slice(0, 400)})` : ''}`);
    await this.save();
    return Boolean(ok);
  }

  async time(name, started) {
    this.state.timings = { ...(this.state.timings ?? {}), [name]: Math.round((Date.now() - started) / 1000) };
    await this.save();
  }

  async save() {
    await writeFile(this.stateFile, JSON.stringify(this.state, null, 2));
  }

  async keep(file, value) {
    await writeFile(path.join(this.out, proofName(file)), typeof value === 'string' ? value : JSON.stringify(value, null, 2));
  }
}

// ---------- HTTP ----------

/** One call to L. Writes carry the owner mark; node:http waits as long as asked (fetch gives up after 5 minutes). */
function call(lPort, pathname, { method = 'GET', body, timeoutMs = 120_000, headers = {} } = {}) {
  const port = localPort(lPort);
  const url = new URL(pathOn('L', pathname), 'http://l.invalid');
  if (!url.searchParams.has('workspace')) url.searchParams.set('workspace', WORKSPACE);
  const payload = body === undefined ? undefined : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const request = http.request({
      host: '127.0.0.1', port, path: `${url.pathname}${url.search}`, method,
      headers: { host: `127.0.0.1:${port}`, ...(method === 'GET' ? {} : OWNER_WRITE), ...headers, ...(payload !== undefined ? { 'content-length': Buffer.byteLength(payload) } : {}) },
      timeout: timeoutMs,
    }, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json;
        try { json = JSON.parse(text); } catch { json = undefined; }
        resolve({ status: response.statusCode ?? 0, text, json });
      });
      response.on('error', reject);
    });
    request.on('timeout', () => request.destroy(new Error(`${method} ${url.pathname} took longer than ${Math.round(timeoutMs / 1000)} s`)));
    request.on('error', reject);
    request.end(payload);
  });
}

const problemText = (answer) => {
  const problem = answer.json?.problem;
  return problem ? `${problem.code}: ${problem.message}${problem.detail ? ` (${problem.detail})` : ''}${problem.action ? ` Next: ${problem.action}` : ''}` : `${answer.status} ${answer.text.slice(0, 300)}`;
};

/** Follows L's live fleet events and keeps every one (machine steps, actions, problems) in events.jsonl. */
function followEvents(lPort, file) {
  const port = localPort(lPort);
  let stopped = false;
  let request;
  let after;
  let writes = Promise.resolve();
  const loop = (async () => {
    while (!stopped) {
      await new Promise((resolve) => {
        const query = new URLSearchParams({ workspace: WORKSPACE, ...(after ? { after } : {}) });
        request = http.get({ host: '127.0.0.1', port, path: `/api/fleet/events?${query}`, headers: { host: `127.0.0.1:${port}`, accept: 'text/event-stream' } }, (response) => {
          let buffer = '';
          response.setEncoding('utf8');
          response.on('data', (chunk) => {
            buffer += chunk;
            let end;
            while ((end = buffer.indexOf('\n\n')) >= 0) {
              const frame = buffer.slice(0, end);
              buffer = buffer.slice(end + 2);
              const data = frame.split('\n').filter((line) => line.startsWith('data: ')).map((line) => line.slice(6)).join('\n');
              if (!data) continue;
              try {
                const event = JSON.parse(data);
                if (event.id) after = event.id;
                writes = writes.then(() => appendFile(file, `${JSON.stringify(event)}\n`))
                  .catch((error) => console.error(oneLine(`! could not keep a fleet event: ${error.message ?? error}`)));
                if (event.kind === 'machine.step' || event.problem) {
                  console.log(oneLine(`  event ${event.kind}${event.step ? ` [${event.step}]` : ''}: ${event.text ?? event.message ?? ''}${event.problem ? `  PROBLEM ${event.problem.code}: ${event.problem.message}` : ''}`));
                }
              } catch { /* a keepalive or a partial frame */ }
            }
          });
          response.on('end', resolve);
          response.on('error', resolve);
        });
        request.on('error', resolve);
      });
      if (!stopped) await pause(2_000);
    }
  })();
  return { stop: async () => { stopped = true; request?.destroy(); await loop.catch(() => undefined); await writes; } };
}

// ---------- outside services (keys read from files, never printed) ----------

async function imageExists() {
  const token = await fetch(`https://ghcr.io/token?scope=repository:${IMAGE_REPO}:pull`, { signal: AbortSignal.timeout(30_000) })
    .then((response) => response.json()).then((json) => json.token);
  const response = await fetch(`https://ghcr.io/v2/${IMAGE_REPO}/manifests/${VERSION}`, {
    method: 'HEAD', signal: AbortSignal.timeout(30_000),
    headers: {
      authorization: `Bearer ${token}`,
      accept: 'application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json',
    },
  });
  return { exists: response.status === 200, status: response.status, digest: response.headers.get('docker-content-digest') ?? undefined };
}

/** The RunPod API key from --runpod-key-file; the file may hold that key and nothing else. */
function runpodKey(options) {
  if (!options['runpod-key-file']) throw new Error('--runpod-key-file is required');
  const key = readFileSync(path.resolve(options['runpod-key-file']), 'utf8').trim();
  if (!/^[A-Za-z0-9_-]{16,256}$/.test(key)) throw new Error('--runpod-key-file does not hold one RunPod API key (letters, digits, "_" and "-" only)');
  return key;
}

async function runpod(options, method, route, body) {
  const response = await fetch(`${RUNPOD_API}${pathOn('RunPod', route)}`, {
    method, signal: AbortSignal.timeout(60_000),
    headers: { authorization: `Bearer ${runpodKey(options)}`, accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await response.text();
  let json;
  try { json = JSON.parse(text); } catch { json = undefined; }
  return { status: response.status, json };
}

async function runpodSnapshot(options) {
  const [pods, volumes, secrets, me] = await Promise.all([
    runpod(options, 'GET', '/v2/pods'), runpod(options, 'GET', '/v2/network-volumes'), runpod(options, 'GET', '/v2/account/secrets'),
    runpod(options, 'POST', '/graphql', { query: 'query { myself { clientBalance currentSpendPerHr } }' }),
  ]);
  return {
    at: new Date().toISOString(),
    pods: (pods.json?.pods ?? []).map((pod) => ({ id: pod.id, name: pod.name, status: pod.status, costPerHour: pod.cost, startedAt: pod.startedAt, gpu: pod.gpu?.id })),
    volumes: (volumes.json?.networkVolumes ?? []).map((volume) => ({ id: volume.id, name: volume.name })),
    secrets: (secrets.json?.secrets ?? []).map((secret) => secret.name),
    balanceUsd: me.json?.data?.myself?.clientBalance,
    spendPerHourUsd: me.json?.data?.myself?.currentSpendPerHr,
  };
}

function modalCli(args) {
  const result = spawnSync('modal', args, { encoding: 'utf8', timeout: 120_000, windowsHide: true, shell: process.platform === 'win32' });
  if (result.status !== 0) return { ok: false, text: `${result.stderr || result.stdout || result.error?.message || ''}`.slice(0, 500) };
  try { return { ok: true, json: JSON.parse(result.stdout) }; } catch { return { ok: true, text: result.stdout.slice(0, 2000) }; }
}

/** Today's Modal cost of the Fleet app, from Modal's own billing report. */
function modalFleetCostToday() {
  const report = modalCli(['billing', 'report', '--for', 'today', '--json']);
  if (!report.ok || !Array.isArray(report.json)) return { problem: report.text ?? 'no report' };
  const rows = report.json.filter((row) => row.description === MODAL_APP);
  return { usd: rows.reduce((sum, row) => sum + Number(row.cost ?? 0), 0), rows };
}

function modalSnapshot() {
  const containers = modalCli(['container', 'list', '--json']);
  const volumes = modalCli(['volume', 'list', '--json']);
  const secrets = modalCli(['secret', 'list', '--json']);
  const apps = modalCli(['app', 'list', '--json']);
  const name = (row) => String(row.Name ?? row.name ?? row.Description ?? row.description ?? row['App Name'] ?? '');
  const fleetApp = Array.isArray(apps.json) ? apps.json.find((row) => row.description === MODAL_APP) : undefined;
  return {
    at: new Date().toISOString(),
    fleetAppTasks: fleetApp ? Number(fleetApp.tasks ?? 0) : 0,
    fleetContainers: Array.isArray(containers.json)
      ? containers.json.filter((row) => row.app_name === MODAL_APP).map((row) => ({ id: row.container_id, started: row.start_time }))
      : { problem: containers.text },
    fleetVolumes: Array.isArray(volumes.json) ? volumes.json.map(name).filter((value) => value.startsWith('flujo-fleet-')) : { problem: volumes.text },
    fleetSecrets: Array.isArray(secrets.json) ? secrets.json.map(name).filter((value) => /flujo[-_]fleet/i.test(value)) : { problem: secrets.text },
  };
}

// ---------- L: the throwaway FLUJO on this computer ----------

function nodeScript(args, { timeoutMs } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let output = '';
    child.stdout.on('data', (chunk) => { output += chunk; process.stdout.write(chunk); });
    child.stderr.on('data', (chunk) => { output += chunk; process.stderr.write(chunk); });
    const timer = timeoutMs ? setTimeout(() => child.kill(), timeoutMs) : undefined;
    child.on('exit', (code) => { if (timer) clearTimeout(timer); resolve({ code, output }); });
  });
}

async function seedL(check, options, dataDir) {
  for (const name of ['seed-from', 'claude', 'codex']) if (!options[name]) throw new Error(`--${name} is required`);
  const credentials = new Map([['anthropic', options.claude], ...(options.agy ? [['antigravity-cli', options.agy]] : []), ['codex', options.codex]]);
  await seedCredentials(path.resolve(options['seed-from']), credentials, dataDir);
  const modelsFile = path.join(dataDir, 'workspaces', WORKSPACE, 'db', 'models.json');
  const models = JSON.parse(await readFile(modelsFile, 'utf8'));
  for (const model of models) {
    if (model.id !== options.claude) continue;
    model.name = CLAUDE_NAME;
    model.displayName = CLAUDE_DISPLAY;
    model.reasoningEffort = 'low';
  }
  await writeFile(modelsFile, JSON.stringify(models, null, 2));
  await check.log(`seeded ${models.length} models (still encrypted): ${models.map((model) => `${model.displayName || model.name} [${model.provider}]`).join(', ')}`);
}

async function codexLastRefresh(file) {
  try {
    const value = JSON.parse(await readFile(file, 'utf8')).last_refresh;
    return typeof value === 'string' ? value : undefined;
  } catch {
    return undefined;
  }
}

const hostCodexAuth = () => path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'auth.json');
const lCodexAuth = (dataDir) => path.join(dataDir, 'workspaces', WORKSPACE, 'db', 'codex-runtime', 'auth.json');

// ---------- steps ----------

async function startL(check, options) {
  const started = Date.now();
  const { state } = check;
  state.codexHostBefore = state.codexHostBefore ?? await codexLastRefresh(hostCodexAuth());
  if (!state.dataDir) {
    state.dataDir = await mkdtemp(path.join(options['data-parent'] ? path.resolve(options['data-parent']) : os.tmpdir(), 'flujo-fleet-cloud-'));
    await check.save();
    await seedL(check, options, state.dataDir);
  }
  state.port = state.port ?? await freePort();
  await check.save();
  const launchStarted = Date.now();
  const launched = await nodeScript(['scripts/flujo-drive.mjs', 'launch', '--mode', 'start', ...(options.agy ? ['--real-agy'] : []), '--data-dir', state.dataDir, '--port', String(state.port)]);
  await check.time('launchL', launchStarted);
  if (!await check.result('L (throwaway FLUJO on this computer) starts', launched.code === 0, `http://127.0.0.1:${state.port}`)) throw new Error('L did not start');
  const port = state.port;

  await call(port, '/api/storage', { method: 'POST', body: { key: 'speech_settings', value: { onboarding: { completed: true }, telemetry: { enabled: false } } } }).catch(() => undefined);
  const models = (await call(port, '/api/model')).json;
  const list = Array.isArray(models) ? models : models?.models ?? [];
  const seeded = [options.claude, options.agy, options.codex].filter(Boolean);
  await check.result('L has the seeded models', seeded.every((id) => list.some((model) => model.id === id)), list.map((model) => model.displayName || model.name).join(', '));

  const agent = (await call(port, '/api/flow/default-agent-flujo')).json;
  const flow = agent?.flow ?? agent;
  if (!flow?.nodes) throw new Error('The built-in FLUJO agent is missing on L');
  flow.nodes = flow.nodes.map((node) => (node.type === 'process'
    ? { ...node, data: { ...node.data, properties: { ...(node.data?.properties ?? {}), boundModel: firstDriver(options).modelId } } }
    : node));
  const saved = await call(port, '/api/flow/default-agent-flujo', { method: 'PUT', body: flow });
  await check.result(`the built-in FLUJO agent runs on ${firstDriver(options).label}`, saved.status < 300, `${saved.status}`);
  state.agentName = flow.name;

  const accounts = (await call(port, '/api/fleet/accounts')).json?.accounts ?? [];
  let runpodAccount = accounts.find((account) => account.provider === 'runpod');
  if (!runpodAccount) {
    const added = await call(port, '/api/fleet/accounts', { method: 'POST', body: { provider: 'runpod', label: 'RunPod', secret: { apiKey: runpodKey(options) } }, timeoutMs: 120_000 });
    runpodAccount = added.json?.account;
    await check.result('the RunPod account is linked (key checked by RunPod)', added.status < 300 && runpodAccount, added.status < 300 ? `${runpodAccount?.status}, $${runpodAccount?.balanceUsd}, ${runpodAccount?.problem?.message ?? ''}` : problemText(added));
  }
  let modalAccount = accounts.find((account) => account.provider === 'modal');
  if (!modalAccount) {
    const offer = await call(port, '/api/fleet/accounts/modal-profile');
    await check.log(`Modal login offered: ${JSON.stringify(offer.json)}`);
    const imported = await call(port, '/api/fleet/accounts/modal-profile', { method: 'POST', body: {}, timeoutMs: 120_000 });
    modalAccount = imported.json?.account;
    await check.result('the Modal login of this computer is imported', imported.status < 300 && modalAccount, imported.status < 300 ? `${modalAccount?.status} ${modalAccount?.identity ?? ''}` : problemText(imported));
  }
  state.accounts = { runpod: runpodAccount?.accountId, modal: modalAccount?.accountId };
  await check.save();
  if (!runpodAccount || !modalAccount) throw new Error('An account could not be linked');

  await check.time('startL', started);
}

async function makeMachines(check, options) {
  const started = Date.now();
  const { state } = check;
  const port = state.port;
  const waitMinutes = Number(options['image-wait-minutes'] ?? 0);
  let image = await imageExists();
  for (const deadline = Date.now() + waitMinutes * 60_000; !image.exists && Date.now() < deadline;) {
    await check.log(`the image ghcr.io/${IMAGE_REPO}:${VERSION} is not there yet (${image.status}); waiting`);
    await pause(60_000);
    image = await imageExists();
  }
  if (!await check.result(`the official image ghcr.io/${IMAGE_REPO}:${VERSION} exists`, image.exists, image.digest ?? `registry answered ${image.status}`)) {
    throw new Error('The image of this version is not published; nothing was made.');
  }

  state.runpodBefore = await runpodSnapshot(options);
  state.modalBefore = { ...modalSnapshot(), cost: modalFleetCostToday() };
  state.codexHostBefore = await codexLastRefresh(hostCodexAuth());
  await check.log(`RunPod before: balance USD ${state.runpodBefore.balanceUsd}, pods ${state.runpodBefore.pods.map((pod) => `${pod.name} (${pod.status})`).join(', ')}`);
  await check.save();

  const info = (await call(port, '/api/fleet/machines')).json;
  const runpodSize = options['runpod-size'] ?? 'gpu';
  const gpu = info?.sizes?.runpod?.find((preset) => preset.id === runpodSize);
  const small = info?.sizes?.modal?.find((preset) => preset.id === 'small');
  await check.keep('sizes.json', info?.sizes ?? {});
  if (!gpu || !small) throw new Error(`Fleet offers no RunPod "${runpodSize}" or Modal "small" size: ${JSON.stringify(info?.sizes ?? {}).slice(0, 300)}`);
  await check.log(`sizes: RunPod ${runpodSize} ${gpu.providerType} (${gpu.cost?.note ?? JSON.stringify(gpu.cost)}); Modal small ${small.providerType} (${small.cost?.note ?? JSON.stringify(small.cost)})`);

  const ownEvents = !check.events;
  const events = check.events ?? followEvents(port, path.join(check.out, 'events.jsonl'));
  try {
    const wanted = [
      { key: 'runpod', body: { provider: 'runpod', accountId: state.accounts.runpod, name: RUNPOD_NAME, size: gpu.size, power: 'sleep-when-idle', idleMinutes: IDLE_MINUTES,
        copy: { items: [{ kind: 'model', id: options.claude }], withSecrets: true } } },
      { key: 'modal', body: { provider: 'modal', accountId: state.accounts.modal, name: MODAL_NAME, size: small.size, power: 'sleep-when-idle', idleMinutes: IDLE_MINUTES,
        copy: { items: [{ kind: 'login', id: 'codex' }, { kind: 'model', id: options.codex }], withSecrets: true } } },
    ];
    state.creations = state.creations ?? {};
    const createStarted = Date.now();
    const ask = async ({ key, body }) => {
      const made = await call(port, '/api/fleet/machines', { method: 'POST', body, timeoutMs: 120_000 });
      await check.result(`Fleet starts making ${body.name}`, made.status === 202 && made.json?.creationId, made.status === 202 ? made.json.creationId : problemText(made));
      state.creations[key] = { ...state.creations[key], creationId: made.json?.creationId, name: body.name, startedAt: new Date().toISOString(), retryAt: undefined };
      await check.save();
    };
    for (const entry of wanted) {
      if (state.creations[entry.key]?.creationId) continue;
      await ask(entry);
    }
    const capacityUntil = Date.now() + Number(options['capacity-wait-minutes'] ?? 30) * 60_000;
    const deadline = Date.now() + 40 * 60_000 + Number(options['capacity-wait-minutes'] ?? 30) * 60_000;
    const open = new Set(Object.keys(state.creations).filter((key) => state.creations[key].creationId && !state.creations[key].final));
    while (open.size && Date.now() < deadline) {
      await pause(10_000);
      for (const entry of wanted) {
        if (open.has(entry.key) && state.creations[entry.key].retryAt && Date.now() >= state.creations[entry.key].retryAt) await ask(entry);
      }
      const creations = (await call(port, '/api/fleet/machines').catch(() => ({ json: undefined }))).json?.creations ?? [];
      for (const key of [...open]) {
        const view = creations.find((creation) => creation.creationId === state.creations[key].creationId);
        if (!view) continue;
        state.creations[key].view = view;
        if (['failed', 'cleaned-up'].includes(view.state) && view.problem?.code === 'PROVIDER_NO_CAPACITY' && Date.now() < capacityUntil) {
          state.creations[key].noCapacity = (state.creations[key].noCapacity ?? 0) + 1;
          state.creations[key].retryAt = Date.now() + 120_000;
          state.creations[key].creationId = undefined;
          await check.log(`${state.creations[key].name}: no free machine of this size (${state.creations[key].noCapacity}x: ${view.problem.detail ?? view.problem.message}); asking again in 2 minutes`);
          await check.save();
          continue;
        }
        if (['done', 'failed', 'cleaned-up'].includes(view.state)) {
          open.delete(key);
          state.creations[key].final = view.state;
          state.creations[key].seconds = Math.round((Date.now() - createStarted) / 1000);
          await check.time(`create-${key}`, createStarted);
          await check.result(`${state.creations[key].name} is made, linked and copied to`, view.state === 'done' && view.machineId && !view.problem,
            `${view.state} at step ${view.step}${view.machineId ? `, ${view.machineId}` : ''}${view.address ? `, ${view.address}` : ''}${view.problem ? `; ${view.problem.code}: ${view.problem.message} ${view.problem.detail ?? ''} ${view.problem.action ?? ''}` : ''}`);
          if (view.machineId) state.machines = { ...(state.machines ?? {}), [key]: { machineId: view.machineId, name: state.creations[key].name, address: view.address } };
        }
      }
      await check.save();
    }
    for (const key of open) await check.result(`${state.creations[key].name} is made within 40 minutes`, false, JSON.stringify(state.creations[key].view ?? {}));
  } finally {
    if (ownEvents) await events.stop();
  }
  await check.time('makeMachines', started);

  for (const [key, machine] of Object.entries(state.machines ?? {})) {
    const resources = await call(port, `/api/fleet/machines/${encodeURIComponent(machine.machineId)}/resources`, { timeoutMs: 300_000 });
    const names = (resources.json?.models ?? []).map((model) => model.displayName || model.name);
    await check.keep(`resources-${key}.json`, resources.json ?? resources.text);
    const expected = key === 'runpod' ? CLAUDE_DISPLAY : undefined;
    await check.result(`${machine.name} lists the copied model`, resources.status === 200 && (expected ? names.includes(expected) : names.length > 0), names.join(', ') || problemText(resources));
  }
}

const JS_GOAL = [
  'Write a small JavaScript module, properly tested.',
  'Hand in two files with factory_submit_workspace: `slugify.js` exporting `slugify(text)` (CommonJS `module.exports = { slugify }`): lower-case the text,',
  'remove accents (é -> e, ü -> u), turn every run of characters other than a-z and 0-9 into a single "-", and drop "-" at the start and end',
  '(so slugify("  Héllo, Wörld!  ") === "hello-world" and slugify("") === ""), and `slugify.test.js` with at least 6 cases using Node\'s built-in test runner',
  '(`node:test` and `node:assert/strict`).',
  'The members run on an API model and have no shell, and a FLUJO team cannot run a verification gate, so nobody runs the tests:',
  'keep the job review-only. The reviewer reads both files, traces every test case through slugify.js by hand, and accepts only when every case holds.',
  'The lead\'s final answer must contain the full text of both files and the reviewer\'s verdict, saying the tests were traced by hand, not run.',
].join(' ');

const PY_GOAL = [
  'Write a small Python module, properly tested.',
  'In your working folder create `duration.py` with `parse_duration(text: str) -> int` that returns seconds for strings like',
  '"1h30m" (5400), "45s" (45), "2h" (7200), "1h2m3s" (3723) and "90m" (5400): units h, m and s, each at most once and in that order,',
  'surrounding whitespace ignored; it raises ValueError for empty or malformed input such as "", "abc", "1x", "1m1h" and "h".',
  'Create `test_duration.py` with at least 8 pytest tests, including the ValueError cases, and run `python -m pytest -q` until all pass',
  '(install pytest with `pip install pytest` first if it is missing).',
  'The reviewer runs the tests itself and accepts only when all of them pass.',
  'The lead\'s final answer must contain the full text of both files and the output of the last pytest run.',
].join(' ');

/** The machines that were made, each with the team it gets. */
function teamPlans(state) {
  return [
    state.machines?.runpod && { name: RUNPOD_NAME, model: CLAUDE_DISPLAY, members: '"lena" (role lead), "bob" (role builder) and "rita" (role reviewer)', goal: JS_GOAL },
    state.machines?.modal && { name: MODAL_NAME, model: state.codexModelName, members: '"leo" (role lead), "cody" (role builder) and "rhea" (role reviewer)', goal: PY_GOAL },
  ].filter(Boolean);
}

function chatMessage(state) {
  const plans = teamPlans(state);
  const one = plans.length === 1;
  return [
    `Please run real work on ${one ? 'a cloud machine' : `${plans.length} cloud machines`} of my FLUJO fleet, using your fleet tools.`,
    `1. Call fleet_machines and check that ${plans.map((plan) => `"${plan.name}"`).join(' and ')} ${one ? 'is' : 'are'} there and which models ${one ? 'it offers' : 'each offers'}.`,
    ...plans.flatMap((plan, index) => [
      `${index + 2}. Call fleet_start_team on machine "${plan.name}" with three members, all with model "${plan.model}": ${plan.members}.`,
      `   Goal: ${plan.goal}`,
    ]),
    `${plans.length + 2}. Follow ${one ? 'the team' : 'every team'} with fleet_team (action "status") until ${one ? 'it is' : 'each one is'} finished, failed or stopped. Between checks wait about a minute`,
    '   (for example run a 60 second sleep with your shell tool). Keep following while any team is still working; do not end your turn early.',
    `${plans.length + 3}. Then report for each team: its final status, the files it made, the test results and the reviewer's verdict, quoting the lead's final answer.`,
  ].join('\n');
}

async function teamsOnMachines(port, state) {
  const overview = (await call(port, '/api/fleet?refresh=1', { timeoutMs: 300_000 }).catch(() => ({ json: undefined }))).json;
  const ids = new Set(Object.values(state.machines ?? {}).map((machine) => machine.machineId));
  const swarms = [...(overview?.swarms ?? []), ...(overview?.machines ?? []).flatMap((machine) => machine.swarms ?? [])]
    .filter((swarm) => ids.has(swarm.machineId));
  const unique = new Map(swarms.map((swarm) => [`${swarm.machineId}/${swarm.swarmId}`, swarm]));
  return { swarms: [...unique.values()], machines: overview?.machines ?? [] };
}

/** Elapsed cloud cost so far, from what each machine costs an hour while it runs. */
function spentSoFar(state) {
  const hours = (since) => (since ? (Date.now() - Date.parse(since)) / 3_600_000 : 0);
  const runpodRate = state.costRates?.runpodPerHour ?? 0.3;
  const modalRate = state.costRates?.modalPerHour ?? 0.4;
  return { runpod: hours(state.creations?.runpod?.startedAt) * runpodRate, modal: hours(state.creations?.modal?.startedAt) * modalRate };
}

async function readCostRates(check, options) {
  const snapshot = await runpodSnapshot(options).catch(() => undefined);
  const machineKeyPod = snapshot?.pods.find((pod) => pod.name?.startsWith(`flujo-${RUNPOD_NAME}`));
  check.state.costRates = {
    runpodPerHour: Number(machineKeyPod?.costPerHour ?? 0.3) + 0.01,
    // Modal sandbox prices (December 2026): $0.1419 per core and $0.024 per GiB an hour; "small" is 2 cores, 2 GB.
    modalPerHour: 2 * 0.1419 + 2 * 0.024,
  };
  await check.save();
}

async function followTeams(check, options, { until, label }) {
  const { state } = check;
  const port = state.port;
  const limits = { runpod: Number(options['max-runpod-usd'] ?? 1.5), modal: Number(options['max-modal-usd'] ?? 2) };
  let last = '';
  for (;;) {
    const { swarms } = await teamsOnMachines(port, state);
    state.teams = swarms.map((swarm) => ({ machineId: swarm.machineId, teamId: swarm.swarmId, title: swarm.title, status: swarm.status, tasks: swarm.tasks, members: swarm.members?.map((member) => `${member.name}:${member.role}:${member.state}`) }));
    await check.save();
    const line = state.teams.map((team) => `${team.title?.slice(0, 40)} ${team.status} ${JSON.stringify(team.tasks)} [${team.members?.join(' ')}]`).join(' | ');
    if (line !== last) { await check.log(`${label}: ${line || 'no team on the cloud machines yet'}`); last = line; }
    const spent = spentSoFar(state);
    if (spent.runpod > limits.runpod * 0.9 || spent.modal > limits.modal * 0.9) {
      await check.result('the work stayed within the money limits', false, `RunPod about $${spent.runpod.toFixed(2)}, Modal about $${spent.modal.toFixed(2)}`);
      return 'over-budget';
    }
    if (await until(state.teams)) return 'done';
    if (Date.now() > state.workDeadline) return 'timeout';
    await pause(30_000);
  }
}

async function stopTeams(check, why) {
  const { state } = check;
  for (const team of state.teams ?? []) {
    if (!['working', 'paused', 'running', 'starting'].includes(team.status)) continue;
    const stopped = await call(state.port, `/api/fleet/swarms/${encodeURIComponent(team.teamId)}/action`, { method: 'POST', body: { machineId: team.machineId, action: 'stop' }, timeoutMs: 300_000 }).catch((error) => ({ status: 0, text: error.message, json: undefined }));
    await check.log(`stopped team ${team.teamId} on ${team.machineId} (${why}): ${stopped.status} ${stopped.text.slice(0, 200)}`);
  }
}

const finished = (teams, count) => teams.length >= count && teams.every((team) => ['finished', 'failed', 'stopped'].includes(team.status));

const FLEET_TOOLS = ['fleet_start_team', 'fleet_machines', 'fleet_team', 'fleet_ask', 'fleet_power'];

/** The fleet tool a chat called, from the name the model saw (FLUJO may add "mcp_" and a short suffix: mcp_fleet_team_ab12cd). */
export function fleetToolOf(name) {
  const plain = String(name ?? '').replace(/^mcp_/, '');
  return FLEET_TOOLS.find((tool) => plain === tool || new RegExp(`^${tool}_[a-z0-9]{4,8}$`, 'i').test(plain)) ?? null;
}

/** FLUJO's own check of a model: one direct call, secret-free answer. */
async function modelCheck(port, modelId) {
  const answer = await call(port, '/api/model/test', { method: 'POST', body: { modelId }, timeoutMs: 300_000 });
  const json = answer.json ?? {};
  return { ok: Boolean(json.ok), model: json.model, error: json.sdk?.error?.message ?? json.adapter?.error?.message ?? json.error, diagnosis: json.diagnosis };
}

/** A pod this check made: not there before it started, or (when no list was taken before) one Fleet named. */
function isNewPod(pod, before) {
  return before ? !before.pods.some((old) => old.id === pod.id) : String(pod.name ?? '').startsWith('flujo-');
}

/** The chat on L runs on agy when an agy model is given (only with the person's own sign-in), else on the Claude model. */
function firstDriver(options) {
  return options.agy ? { label: 'agy', modelId: options.agy } : { label: 'claude', modelId: options.claude };
}

async function bindAgent(port, modelId) {
  const flow = (await call(port, '/api/flow/default-agent-flujo')).json;
  flow.nodes = flow.nodes.map((node) => (node.type === 'process'
    ? { ...node, data: { ...node.data, properties: { ...(node.data?.properties ?? {}), boundModel: modelId } } }
    : node));
  return (await call(port, '/api/flow/default-agent-flujo', { method: 'PUT', body: flow })).status;
}

/** One driver (agy, or the fallback) gets the whole job in one chat message and follows the teams to the end. */
async function drive(check, options, driver) {
  const { state } = check;
  const port = state.port;
  const conversationId = randomUUID();
  const now = Date.now();
  const created = await call(port, '/v1/chat/conversations', { method: 'POST', body: { id: conversationId, title: `Fleet cloud check (#1893), ${driver.label}`, flowId: 'default-agent-flujo', createdAt: now, updatedAt: now } });
  await check.log(`${driver.label}: chat ${conversationId} created (${created.status})`);
  driver.conversationId = conversationId;
  state.conversationId = conversationId;
  await check.save();
  const message = chatMessage(state);
  await check.keep('chat-message.txt', message);

  const send = async (text) => call(port, '/v1/chat/completions', {
    method: 'POST', timeoutMs: Math.max(60_000, state.workDeadline - Date.now() + 10 * 60_000),
    body: {
      model: `flow-${state.agentName ?? 'FLUJO'}`, stream: false, messages: [{ role: 'user', content: text }],
      metadata: { flujo: 'true', appendMessages: 'true', requireApproval: 'false', conversationId },
    },
  });

  let turns = 0;
  let outcome = 'running';
  const replies = [];
  let pending = send(message);
  const watcher = (async () => {
    while (outcome === 'running') {
      const result = await followTeams(check, options, { until: async () => outcome !== 'running', label: `teams (${driver.label})` });
      if (result !== 'done' && outcome === 'running') {
        outcome = result;
        await stopTeams(check, result);
        await call(port, `/v1/chat/conversations/${conversationId}/cancel`, { method: 'POST', body: {} }).catch(() => undefined);
      }
    }
  })();
  try {
    for (;;) {
      const answer = await pending.catch((error) => ({ status: 0, text: error.message, json: undefined }));
      turns += 1;
      const reply = answer.json?.choices?.[0]?.message?.content ?? '';
      const words = reply || answer.json?.error?.message || answer.text.slice(0, 2000);
      replies.push({ turn: turns, status: answer.status, reply: words, ...(answer.json?.error ? { error: { code: answer.json.error.code, type: answer.json.error.type, message: answer.json.error.message } } : {}) });
      await check.keep(`chat-replies-${driver.label}.json`, replies);
      await check.log(`${driver.label} turn ${turns} ended (${answer.status}): ${String(words).replace(/\s+/g, ' ').slice(0, 400)}`);
      if (outcome !== 'running') break;
      if (answer.status !== 200 && turns >= 2) break;
      const { swarms } = await teamsOnMachines(port, state);
      if (swarms.length === 0 && turns >= 2) break;
      if (finished(swarms, teamPlans(state).length)) { outcome = 'done'; break; }
      if (turns >= 8 || Date.now() > state.workDeadline) break;
      pending = send(swarms.length === 0
        ? 'You have not started the teams yet. Please start them now with fleet_start_team as asked, then follow them as asked.'
        : 'Please keep following the teams with fleet_team (action "status") until every one is finished, then give the report I asked for.');
    }
  } finally {
    if (outcome === 'running') outcome = 'chat-ended';
    await watcher.catch(() => undefined);
  }

  const transcript = await call(port, `/v1/chat/conversations/${conversationId}`, { timeoutMs: 120_000 });
  await check.keep(`chat-transcript-${driver.label}.json`, transcript.json ?? transcript.text);
  const messages = transcript.json?.messages ?? transcript.json?.conversation?.messages ?? [];
  const toolCalls = messages.flatMap((entry) => (entry.tool_calls ?? entry.toolCalls ?? []).map((callEntry) => callEntry.function?.name ?? callEntry.name)).filter(Boolean);
  const fleetCalls = toolCalls.map(fleetToolOf).filter(Boolean);
  const counts = fleetCalls.reduce((all, name) => ({ ...all, [name]: (all[name] ?? 0) + 1 }), {});
  driver.toolCalls = counts;
  driver.outcome = outcome;
  driver.turns = turns;
  await check.result(`${driver.label} called fleet_machines`, Boolean(counts.fleet_machines), JSON.stringify(counts));
  const wanted = teamPlans(state).length;
  await check.result(`${driver.label} started a team on each cloud machine with fleet_start_team`, (counts.fleet_start_team ?? 0) >= wanted && (state.teams ?? []).length >= wanted, `${counts.fleet_start_team ?? 0} calls, ${(state.teams ?? []).length} team(s) on ${wanted} cloud machine(s)`);
  await check.result(`${driver.label} followed the teams with fleet_team`, Boolean(counts.fleet_team), `${counts.fleet_team ?? 0} calls`);
  return (state.teams ?? []).length >= wanted;
}

async function work(check, options) {
  const started = Date.now();
  const { state } = check;
  const port = state.port;
  if (!state.machines?.runpod && !state.machines?.modal) throw new Error('No machine was made, so there is no work to run on one.');
  if (!state.machines?.runpod || !state.machines?.modal) await check.log(`only ${Object.values(state.machines).map((machine) => machine.name).join(' and ')} was made, so the chat runs the work there`);
  state.workDeadline = Date.now() + Number(options['work-minutes'] ?? 120) * 60_000;
  await readCostRates(check, options);
  const models = (await call(port, '/api/model')).json;
  const codex = (Array.isArray(models) ? models : models?.models ?? []).find((model) => model.id === options.codex);
  state.codexModelName = codex?.displayName || codex?.name || 'gpt-6.1-terra';

  const drivers = [firstDriver(options)];
  const fallback = options['fallback-driver'];
  if (fallback && fallback !== drivers[0].label) drivers.push({ label: fallback, modelId: options[fallback] ?? fallback });
  state.drivers = drivers;
  for (const driver of drivers) {
    const checked = await modelCheck(port, driver.modelId);
    driver.modelCheck = checked;
    await check.result(`${driver.label} answers on L (FLUJO's model check)`, checked.ok, checked.ok ? checked.model : `${checked.error ?? ''} ${checked.diagnosis ?? ''}`);
    const bound = await bindAgent(port, driver.modelId);
    await check.log(`the built-in FLUJO agent now runs on ${driver.label} (${bound})`);
    const teamsStarted = await drive(check, options, driver);
    await check.save();
    if (teamsStarted) { state.driver = driver.label; break; }
    if (driver !== drivers.at(-1)) await check.log(`${driver.label} could not start the teams; trying ${drivers[drivers.indexOf(driver) + 1].label}`);
  }
  await check.time('work', started);
  await collectTeams(check);
}

async function teamsApi(check, options) {
  const { state } = check;
  const port = state.port;
  state.workDeadline = Date.now() + Number(options['work-minutes'] ?? 120) * 60_000;
  await readCostRates(check, options);
  const models = (await call(port, '/api/model')).json;
  const codex = (Array.isArray(models) ? models : models?.models ?? []).find((model) => model.id === options.codex);
  const codexName = codex?.displayName || codex?.name || 'gpt-6.1-terra';
  const plans = [
    { key: 'runpod', goal: JS_GOAL, model: CLAUDE_DISPLAY, names: ['lena', 'bob', 'rita'] },
    { key: 'modal', goal: PY_GOAL, model: codexName, names: ['leo', 'cody', 'rhea'] },
  ];
  for (const plan of plans) {
    const machine = state.machines?.[plan.key];
    if (!machine) continue;
    const { swarms } = await teamsOnMachines(port, state);
    if (swarms.some((swarm) => swarm.machineId === machine.machineId)) continue;
    const [lead, builder, reviewer] = plan.names;
    const started = await call(port, `/api/fleet/machines/${encodeURIComponent(machine.machineId)}/teams`, {
      method: 'POST', timeoutMs: 300_000,
      body: { goal: plan.goal, members: [{ name: lead, role: 'lead', model: plan.model }, { name: builder, role: 'builder', model: plan.model }, { name: reviewer, role: 'reviewer', model: plan.model }] },
    });
    await check.result(`a team starts on ${machine.name} through the Fleet route (fallback)`, started.status < 300 && started.json?.teamId, started.status < 300 ? started.json.teamId : problemText(started));
  }
  const { swarms } = await teamsOnMachines(port, state);
  const withTeam = new Set(swarms.map((swarm) => swarm.machineId)).size;
  const result = await followTeams(check, options, { until: async (teams) => finished(teams, withTeam), label: 'teams (route)' });
  if (result !== 'done') await stopTeams(check, result);
  await collectTeams(check);
}

async function collectTeams(check) {
  const { state } = check;
  const { swarms } = await teamsOnMachines(state.port, state);
  const collected = [];
  for (const swarm of swarms) {
    const team = await call(state.port, `/api/fleet/machines/${encodeURIComponent(swarm.machineId)}/teams/${encodeURIComponent(swarm.swarmId)}`, { timeoutMs: 300_000 });
    const machine = Object.values(state.machines ?? {}).find((entry) => entry.machineId === swarm.machineId);
    const view = team.json?.team;
    collected.push({ machine: machine?.name, machineId: swarm.machineId, teamId: swarm.swarmId, status: view?.status, members: view?.members?.map((member) => ({ name: member.name, role: member.role, model: member.model, state: member.state, lastError: member.lastError })), tasks: view?.tasks?.map((task) => ({ title: task.title, state: task.state ?? task.status, owner: task.owner })), result: view?.result });
    await check.keep(`team-${machine?.name ?? swarm.machineId}.json`, team.json ?? team.text);
    if (view?.result) await check.keep(`team-${machine?.name ?? swarm.machineId}-final-answer.md`, view.result);
    await check.result(`the team on ${machine?.name} finished with an accepted result`, view?.status === 'finished' && Boolean(view?.result), `${view?.status}; ${(view?.result ?? view?.error ?? '').replace(/\s+/g, ' ').slice(0, 300)}`);
  }
  state.collectedTeams = collected;
  await check.save();
}

async function shot(page, out, name) {
  await page.mouse.move(8, 8).catch(() => undefined);
  await page.waitForTimeout(600);
  const file = path.join(out, `${name}.png`);
  await page.screenshot({ path: file });
  console.log(`saved ${file}`);
}

async function proof(check) {
  const { state } = check;
  const base = `http://127.0.0.1:${state.port}`;
  const out = path.join(check.out, 'screens');
  await mkdir(out, { recursive: true });
  const log = (line) => console.log(line);
  const browser = await loadChromium();
  try {
    const context = await browser.newContext({ viewport: DESKTOP, locale: 'en-US', colorScheme: 'dark' });
    const page = await context.newPage();
    await closeSharingNoticeWhenShown(page);
    await gotoWithRetry(page, `${base}/fleet?workspace=${WORKSPACE}`, log);
    await settle(page, log).catch((error) => log(`! ${error.message}`));
    await page.getByTestId('fleet-page').waitFor({ timeout: 180_000 });
    await page.getByRole('button', { name: 'Show everything' }).click().catch(() => undefined);
    await page.waitForTimeout(3000);
    await shot(page, out, '01-fleet-map');
    const list = page.getByRole('navigation', { name: 'Machines, swarms and agents' });
    for (const key of ['runpod', 'modal']) {
      const machine = state.machines?.[key];
      if (!machine) continue;
      const entry = list.getByRole('button', { name: machine.name, exact: true });
      if (await entry.count()) {
        await entry.first().click();
        await page.getByTestId('fleet-machine-panel').waitFor({ timeout: 60_000 }).catch(() => undefined);
        await page.waitForTimeout(1500);
        await shot(page, out, `02-${machine.name}-panel`);
        await page.getByTestId('fleet-machine-panel').getByRole('button', { name: 'Close' }).click().catch(() => undefined);
      }
      if ((state.collectedTeams ?? []).some((team) => team.machineId === machine.machineId)) {
        const swarmButtons = list.getByRole('button').filter({ hasText: /slugify|duration|JavaScript|Python|Write a small/i });
        const count = await swarmButtons.count();
        for (let index = 0; index < count; index += 1) {
          await swarmButtons.nth(index).click();
          const panel = page.getByTestId('fleet-swarm-panel');
          if (!await panel.waitFor({ timeout: 30_000 }).then(() => true, () => false)) continue;
          if (!(await panel.innerText()).includes(machine.name)) continue;
          await page.waitForTimeout(1500);
          await shot(page, out, `03-${machine.name}-team-board`);
          const popupPromise = context.waitForEvent('page', { timeout: 120_000 }).catch(() => undefined);
          await panel.getByRole('button', { name: `Open on ${machine.name}` }).click().catch(() => undefined);
          const popup = await popupPromise;
          if (popup) {
            await popup.waitForURL((url) => url.href !== 'about:blank', { timeout: 120_000 }).catch(() => undefined);
            await popup.waitForLoadState('load', { timeout: 120_000 }).catch(() => undefined);
            await settle(popup, log).catch((error) => log(`! the opened FLUJO: ${error.message}`));
            await popup.setViewportSize(DESKTOP).catch(() => undefined);
            await popup.waitForTimeout(3000);
            await popup.screenshot({ path: path.join(out, `04-${machine.name}-team-chat-there.png`) });
            const card = popup.getByRole('region', { name: 'Ultrateam' }).first();
            if (await card.count()) {
              await card.getByRole('button', { name: 'Open', exact: true }).click().catch(() => undefined);
              const dialog = popup.getByRole('dialog').last();
              if (await dialog.waitFor({ timeout: 60_000 }).then(() => true, () => false)) {
                await popup.waitForTimeout(1500);
                await popup.screenshot({ path: path.join(out, `05-${machine.name}-team-members.png`) });
                for (const tab of ['Board', 'Messages']) {
                  await dialog.getByRole('tab', { name: tab }).click().catch(() => undefined);
                  await popup.waitForTimeout(2000);
                  await popup.screenshot({ path: path.join(out, `06-${machine.name}-team-${tab.toLowerCase()}.png`) });
                }
              }
            }
            await popup.close().catch(() => undefined);
          }
          await panel.getByRole('button', { name: 'Close' }).click().catch(() => undefined);
          break;
        }
      }
    }
    for (const driver of (state.drivers ?? []).filter((entry) => entry.conversationId)) {
      await gotoWithRetry(page, `${base}/chat?conversation=${driver.conversationId}&workspace=${WORKSPACE}`, log);
      await settle(page, log).catch((error) => log(`! ${error.message}`));
      await page.waitForTimeout(4000);
      await page.screenshot({ path: path.join(out, `07-chat-on-L-${driver.label}.png`) });
      await page.screenshot({ path: path.join(out, `07b-chat-on-L-${driver.label}-full.png`), fullPage: true });
    }
    await gotoWithRetry(page, `${base}/fleet?workspace=${WORKSPACE}`, log);
    await settle(page, log).catch(() => undefined);
    await page.getByTestId('fleet-activity').scrollIntoViewIfNeeded().catch(() => undefined);
    await page.waitForTimeout(1500);
    await shot(page, out, '08-fleet-activity');
    await check.result('screenshots of the Fleet page were taken', true, out);
  } finally {
    await browser.close();
  }
}

async function cleanup(check, options) {
  const started = Date.now();
  const { state } = check;
  const port = state.port;
  const alive = port ? await call(port, '/api/fleet/protocol/card', { timeoutMs: 30_000 }).then(() => true, () => false) : false;
  if (alive) {
    for (const key of ['runpod', 'modal']) {
      const machine = state.machines?.[key];
      if (!machine || machine.deleted) continue;
      const slept = await call(port, `/api/fleet/machines/${encodeURIComponent(machine.machineId)}/actions`, { method: 'POST', body: { action: 'sleep' }, timeoutMs: 25 * 60_000 }).catch((error) => ({ status: 0, text: error.message, json: undefined }));
      await check.result(`${machine.name} goes to sleep through Fleet`, slept.status < 300 && slept.status > 0, slept.status < 300 ? JSON.stringify(slept.json).slice(0, 300) : problemText(slept));
      const deleted = await call(port, `/api/fleet/machines/${encodeURIComponent(machine.machineId)}/actions`, { method: 'POST', body: { action: 'delete' }, timeoutMs: 25 * 60_000 }).catch((error) => ({ status: 0, text: error.message, json: undefined }));
      const ok = deleted.status < 300 && deleted.status > 0;
      await check.result(`${machine.name} is deleted through Fleet`, ok, ok ? JSON.stringify(deleted.json).slice(0, 300) : problemText(deleted));
      if (ok) machine.deleted = true;
      await check.save();
    }
    for (let waited = 0; waited < 20; waited += 1) {
      const creations = (await call(port, '/api/fleet/machines').catch(() => ({ json: undefined }))).json?.creations ?? [];
      const cleaning = creations.filter((creation) => creation.state === 'cleaning-up' || creation.state === 'running');
      if (!cleaning.length) break;
      await check.log(`waiting for ${cleaning.map((creation) => `${creation.name} (${creation.state})`).join(', ')}`);
      await pause(30_000);
    }
  } else if (Object.keys(state.machines ?? {}).length) {
    await check.log('! L does not answer: machines cannot be deleted through Fleet; check the providers below by hand');
  }

  if (options['runpod-key-file']) {
    let after;
    for (let attempt = 0; attempt < 12; attempt += 1) {
      after = await runpodSnapshot(options);
      const leftovers = after.pods.filter((pod) => isNewPod(pod, state.runpodBefore));
      if (!leftovers.length && !after.volumes.some((volume) => volume.name?.startsWith('flujo-fleet-')) && !after.secrets.some((name) => name.startsWith('flujo_fleet_'))) break;
      await pause(30_000);
    }
    state.runpodAfter = after;
    const before = state.runpodBefore ?? { pods: [] };
    const ours = after.pods.filter((pod) => isNewPod(pod, state.runpodBefore));
    await check.result('nothing of this check is left at RunPod (pods, volumes, secrets)', ours.length === 0 && !after.volumes.some((volume) => volume.name?.startsWith('flujo-fleet-')) && !after.secrets.some((name) => name.startsWith('flujo_fleet_')),
      `pods now: ${after.pods.map((pod) => `${pod.name} (${pod.status})`).join(', ')}; volumes: ${after.volumes.map((volume) => volume.name).join(', ') || 'none'}; fleet secrets: ${after.secrets.filter((name) => name.startsWith('flujo_fleet_')).join(', ') || 'none'}`);
    const velita = before.pods.filter((pod) => pod.name?.startsWith('velita-'));
    await check.result('the other pods at RunPod are untouched', velita.every((pod) => after.pods.some((now) => now.id === pod.id && now.status === pod.status)),
      velita.map((pod) => `${pod.name} ${pod.status} -> ${after.pods.find((now) => now.id === pod.id)?.status ?? 'gone'}`).join(', '));
  }
  let modal;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    modal = modalSnapshot();
    if (Array.isArray(modal.fleetContainers) && !modal.fleetContainers.length && !modal.fleetAppTasks) break;
    await pause(20_000);
  }
  state.modalAfter = { ...modal, cost: modalFleetCostToday() };
  const leftVolumes = Array.isArray(modal.fleetVolumes) ? modal.fleetVolumes.filter((name) => !(state.modalBefore?.fleetVolumes ?? []).includes(name)) : modal.fleetVolumes;
  await check.result('no Modal sandbox or volume of this check is left', Array.isArray(modal.fleetContainers) && !modal.fleetContainers.length && !modal.fleetAppTasks && Array.isArray(leftVolumes) && !leftVolumes.length,
    `running Fleet containers: ${JSON.stringify(modal.fleetContainers)}; tasks of app ${MODAL_APP}: ${modal.fleetAppTasks}; new Fleet volumes: ${JSON.stringify(leftVolumes)}; Fleet secrets: ${JSON.stringify(modal.fleetSecrets)}`);

  if (state.dataDir) {
    const host = await codexLastRefresh(hostCodexAuth());
    const here = await codexLastRefresh(lCodexAuth(state.dataDir));
    state.codexLogin = { hostBefore: state.codexHostBefore, hostNow: host, onL: here };
    if (here && (!host || Date.parse(here) > Date.parse(host))) {
      await copyFile(lCodexAuth(state.dataDir), hostCodexAuth());
      state.codexLogin.copiedBack = true;
      await check.log(`the Codex login was refreshed during the check (${host} -> ${here}); copied it back to ${hostCodexAuth()}`);
    }
    await check.save();
  }

  costs(check);
  await check.keep('costs.json', state.costs);

  const stopped = await nodeScript(['scripts/flujo-drive.mjs', 'stop']);
  await check.log(`L stopped (${stopped.code})`);
  if (state.dataDir && existsSync(state.dataDir)) {
    await rm(state.dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 1000 });
    await check.result('L\'s throwaway data folder is removed', !existsSync(state.dataDir), state.dataDir);
  }
  await check.time('cleanup', started);
}

function costs(check) {
  const { state } = check;
  const runpodSpent = state.runpodBefore?.balanceUsd !== undefined && state.runpodAfter?.balanceUsd !== undefined
    ? state.runpodBefore.balanceUsd - state.runpodAfter.balanceUsd : undefined;
  const otherPods = (state.runpodBefore?.spendPerHourUsd ?? 0) * ((Date.parse(state.runpodAfter?.at ?? new Date().toISOString()) - Date.parse(state.runpodBefore?.at ?? new Date().toISOString())) / 3_600_000);
  const modalSpent = state.modalAfter?.cost?.usd !== undefined && state.modalBefore?.cost?.usd !== undefined ? state.modalAfter.cost.usd - state.modalBefore.cost.usd : undefined;
  state.costs = {
    runpod: {
      balanceBefore: state.runpodBefore?.balanceUsd, balanceAfter: state.runpodAfter?.balanceUsd, balanceDrop: runpodSpent,
      stoppedPodsDiskMeanwhile: otherPods, thisCheck: runpodSpent !== undefined ? Math.max(0, runpodSpent - otherPods) : undefined,
      podRatePerHour: state.costRates?.runpodPerHour,
    },
    modal: { fleetAppToday: { before: state.modalBefore?.cost?.usd, after: state.modalAfter?.cost?.usd }, thisCheck: modalSpent, note: 'Modal bills in full intervals; the report can lag an hour or more.' },
  };
}

async function status(check) {
  console.log(JSON.stringify({ ...check.state, results: undefined }, null, 2));
  for (const result of check.state.results ?? []) console.log(`${result.ok ? 'PASS' : 'FAIL'}  ${oneLine(result.name)}  ${oneLine(result.detail)}`);
}

export async function main(argv = process.argv.slice(2)) {
  const options = parseOptions(argv);
  if (options.help || !options.command || !options.out) {
    console.log(USAGE);
    return options.help ? 0 : 2;
  }
  const out = path.resolve(options.out);
  await mkdir(out, { recursive: true });
  const check = new Check(out);
  const steps = { 'start-l': startL, machines: makeMachines, prepare: async (c, o) => { await startL(c, o); await makeMachines(c, o); }, work, 'teams-api': teamsApi, proof, cleanup, status };
  if (options.command !== 'run') {
    if (!steps[options.command]) { console.log(USAGE); return 2; }
    await steps[options.command](check, options);
    return (check.state.results ?? []).every((result) => result.ok) ? 0 : 1;
  }
  const started = Date.now();
  let stopping = false;
  const onSignal = async (signal) => {
    if (stopping) return;
    stopping = true;
    await check.log(`${signal}: cleaning up before stopping`);
    await cleanup(check, options).catch((error) => check.log(`! cleanup failed: ${error.stack ?? error.message}`));
    await check.events?.stop();
    check.events = undefined;
    process.exit(130);
  };
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => { void onSignal(signal); });
  try {
    await startL(check, options);
    check.events = followEvents(check.state.port, path.join(check.out, 'events.jsonl'));
    await makeMachines(check, options);
    if (Object.keys(check.state.machines ?? {}).length === 0) throw new Error('No machine was made, so there is no work to run on one.');
    await work(check, options).catch((error) => check.log(`! the ${firstDriver(options).label} chat failed: ${error.stack ?? error.message}`));
    if ((check.state.teams ?? []).length < Object.keys(check.state.machines ?? {}).length) {
      await check.log('the chat did not start a team on every machine; starting the missing ones through the Fleet route to check the rest');
      await teamsApi(check, options);
    }
    await proof(check).catch((error) => check.log(`! screenshots failed: ${error.stack ?? error.message}`));
  } catch (error) {
    await check.log(`! ${error.stack ?? error.message}`);
  } finally {
    if (!stopping) {
      stopping = true;
      await cleanup(check, options).catch((error) => check.log(`! cleanup failed: ${error.stack ?? error.message}`));
    }
    await check.events?.stop();
    check.events = undefined;
    await check.time('total', started);
  }
  const failed = (check.state.results ?? []).filter((result) => !result.ok);
  await check.log(failed.length ? `${failed.length} check(s) failed: ${failed.map((result) => result.name).join('; ')}` : 'every check passed');
  return failed.length ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((code) => { process.exitCode = code; }, (error) => { console.error(error.stack ?? error.message); process.exitCode = 1; });
}
