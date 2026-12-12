#!/usr/bin/env node
/**
 * Harness eval runner (#1701): one command for "before" and "after".
 *
 * Starts a throwaway FLUJO (scripts/flujo-drive.mjs, never the instance on port 4200),
 * a stand-in MCP server that only lists the case set's tools, imports the eval flows and
 * runs the case set (unhobble-core.json) as Harness Lab comparisons, one model, flow and
 * repeat at a time. Results go to a folder outside the checkout: every comparison as
 * returned, and summary.json with one row per model (pass counts per group and case,
 * tokens, labelled cost, characters sent).
 *
 *   node scripts/harness-eval/run.mjs --stub [--groups F0,F1] [--out DIR]
 *       Dry run: a stand-in model that plays every case perfectly. Checks the runner,
 *       the flows and the case set; spends nothing. Every case must pass.
 *   node scripts/harness-eval/run.mjs --tiers small,larger --out DIR [--label TEXT]
 *       [--seed-from DATA_DIR --credential openrouter=MODEL_ID --credential anthropic=MODEL_ID
 *        --credential claude-subscription=MODEL_ID] [--seed-reasoning low]
 *       [--groups F0,F1] [--repeats N] [--parallel N] [--max-usd 20] [--mode dev|start] [--keep] [--guidance full|light]
 *       Live round. --guidance runs every step at that guidance level (#1701), never saved;
 *       run once with full and once with light, then --compare the two summaries.
 *       Credentials are copied still encrypted from DATA_DIR (a data folder without a password:
 *       FLUJO's default encryption, or a key the operating system keeps): the named model entry
 *       and the global variables it names lend their connection to each model of that provider, asking
 *       for the tier's model name and, with --seed-reasoning, that effort; no key leaves its file.
 *       A throwaway FLUJO never uses this computer's own sign-ins: Codex rows are not run,
 *       and a Claude subscription row needs a seeded entry with a stored token.
 *       Each model is checked first; a failed sign-in or a local window below 200k runs
 *       the model's OpenRouter stand-in (labelled) when an OpenRouter credential was given,
 *       otherwise the model is reported as not run. --parallel measures that many models at
 *       once (default 1). A usage limit pauses that model and retries; OpenRouter-reported
 *       cost above --max-usd stops the round, and an OpenRouter model whose price is not
 *       reported is not run.
 *   node scripts/harness-eval/run.mjs --compare BEFORE/summary.json AFTER/summary.json [--allow-commit]
 *       Prints both side by side with a 95% range for "after minus before" per group. Runs that
 *       errored for an outside reason have no verdict; a group with too few verdicts is not
 *       decided. Refuses summaries of different case sets, FLUJO modes or (without
 *       --allow-commit) commits. A run that errored for an outside reason is tried again up to
 *       three more times, with a growing pause.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promises as fs, existsSync, readdirSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { main as drive } from '../flujo-drive.mjs';
import { comparisonCases, flowsOf, loadCaseSet } from './cases.mjs';
import { evalFlows, FLOW_IDS, flowIdFor, SERVER_NAME, serverTools, subagentFlows } from './flows.mjs';
import { compareSummaries, comparisonProblems, modelRow, outsideError, passRate } from './stats.mjs';
import { startOracleModel, startStubMcp, STUB_KEY } from './stubs.mjs';
import { validateSummary } from './validate-summary.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
/** Context length a local model must have; never shrunk for a quick test. */
export const MIN_LOCAL_WINDOW = 200_000;
const MAX_MODEL_CALLS_PER_CASE = 30;
/** A run that errored for an outside reason is tried this many more times, pausing 30 s, 1 min, 2 min (--retry-pause-seconds). */
const OUTSIDE_RETRIES = 3;
const POLL_MS = 3_000;
const USAGE_LIMIT = /usage limit|rate[ _-]?limit|too many requests|\b429\b|quota|credits? (?:exhausted|depleted)|limit (?:resets|will reset)/i;
const DIRECT_PROVIDERS = new Set(['openai', 'azure', 'openrouter', 'requesty', 'martllm', 'anthropic', 'gemini', 'mistral', 'xai', 'ollama', 'litellm', 'claude-subscription']);

export function parseArgs(argv) {
  const options = { credential: [] };
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    assert.ok(arg.startsWith('--'), `Unexpected argument ${arg}`);
    const key = arg.slice(2);
    if (['stub', 'keep', 'allow-commit'].includes(key)) { options[key] = true; continue; }
    if (key === 'compare') { options.compare = [argv[++index], argv[++index]]; continue; }
    const value = argv[++index];
    assert.ok(value !== undefined && !value.startsWith('--'), `--${key} needs a value`);
    if (key === 'credential') options.credential.push(value);
    else options[key] = value;
  }
  return options;
}

/** The results folder must sit outside the checkout (AGENTS.md: run records stay out of the repository). */
export function resultsFolder(out, commit, now = new Date()) {
  const folder = path.resolve(out ?? path.join(ROOT, '..', 'flujo-evals', '1701', `${now.toISOString().slice(0, 10)}-${commit.slice(0, 8)}`));
  const relative = path.relative(ROOT, folder);
  assert.ok(relative.startsWith('..') || path.isAbsolute(relative), `Results must stay outside the checkout: ${folder}`);
  return folder;
}

/** A CLI adapter adds its own harness around FLUJO's prompt, whatever the provider. */
export const routeGroup = (provider, adapter = '') => (DIRECT_PROVIDERS.has(provider) && !/-cli$/.test(adapter) ? 'direct' : 'wrapped');

/** Claude is measured on Haiku 5.5 only; its evidence covers Sonnet and Opus of the same generation (#1701). */
export function claudeModelProblem(model) {
  const claude = ['anthropic', 'claude-subscription'].includes(model.provider) || /claude|opus|sonnet|fable|haiku/i.test(model.name);
  return claude && !/haiku-5[.-]5/.test(model.name)
    ? `${model.label} asks for ${model.name}. Measure Claude on Haiku 5.5: its numbers stand for Sonnet 5.5 and Opus 5.5 on the same route. Use claude-haiku-5-5 (anthropic/claude-haiku-5.5 on OpenRouter).`
    : undefined;
}

/**
 * A throwaway FLUJO never signs in with this computer's own logins: a copy that refreshes
 * rotates the owner's token and breaks the owner's own sign-in.
 */
export function hostLoginProblem(spec, seeded) {
  if (spec.provider === 'codex') {
    return 'Codex rows are not run: a throwaway FLUJO would copy this computer\'s Codex login, and a refresh there rotates the owner\'s token.';
  }
  if (spec.provider === 'claude-subscription' && seeded['claude-subscription'] && !seeded['claude-subscription'].ApiKey) {
    return 'The seeded Claude subscription entry has no stored token, so it would use this computer\'s Claude login; seed one with a token.';
  }
  return undefined;
}

/** Names of the `${global:NAME}` variables a model entry's settings refer to. */
export function referencedGlobals(entries) {
  return new Set(entries.flatMap((entry) => Object.values(entry)
    .filter((value) => typeof value === 'string')
    .flatMap((value) => [...value.matchAll(/\$\{global:([^}]+)\}/g)].map((match) => match[1]))));
}

/** True for a result that failed because the provider's usage limit was reached, not FLUJO's own call budget. */
export const hitUsageLimit = (result) => result.status === 'error'
  && USAGE_LIMIT.test(result.error?.message ?? '') && !/evaluation model-call limit/i.test(result.error?.message ?? '');

function git(args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();
}

function dataFolderOf(seedFrom) {
  const modern = path.join(seedFrom, 'workspaces', 'default-workspace', 'db');
  return existsSync(modern) ? modern : path.join(seedFrom, 'db');
}

/**
 * Copies the encryption key, the named model entries and the global variables they name,
 * all still encrypted, into the throwaway data folder. A key the operating system keeps
 * brings its system key record along; FLUJO decrypts in memory, as it does for the owner.
 * Nothing else leaves the owner's folder: no other model entry, variable or file.
 */
export async function seedCredentials(seedFrom, credentials, data) {
  if (!credentials.size) return {};
  assert.ok(seedFrom, '--credential needs --seed-from');
  const sourceRoot = path.resolve(seedFrom);
  const source = dataFolderOf(sourceRoot);
  const encryption = JSON.parse(await fs.readFile(path.join(source, 'encryption_key.json'), 'utf8'));
  const keptBySystem = encryption.key_protection === 'os-store';
  assert.ok(encryption.encryption_type === 'default' || keptBySystem,
    'Only a data folder without a password (FLUJO\'s default encryption, or a key the operating system keeps) can be seeded.');
  const models = JSON.parse(await fs.readFile(path.join(source, 'models.json'), 'utf8'));
  const target = path.join(data, 'workspaces', 'default-workspace', 'db');
  await fs.mkdir(target, { recursive: true });
  await fs.copyFile(path.join(sourceRoot, 'workspaces', '.workspace-layout.json'), path.join(data, 'workspaces', '.workspace-layout.json'))
    .catch(() => undefined);
  await fs.copyFile(path.join(source, 'encryption_key.json'), path.join(target, 'encryption_key.json'));
  if (keptBySystem) {
    await fs.mkdir(path.join(data, 'keys'), { recursive: true });
    await fs.copyFile(path.join(sourceRoot, 'keys', 'system-key.json'), path.join(data, 'keys', 'system-key.json'));
  }
  const seeded = {};
  for (const [provider, id] of credentials) {
    const entry = models.find((model) => model.id === id);
    assert.ok(entry, `Model ${id} is not in ${seedFrom}`);
    assert.equal(entry.provider, provider, `Model ${id} is a ${entry.provider} model, not ${provider}`);
    seeded[provider] = entry;
  }
  await fs.writeFile(path.join(target, 'models.json'), JSON.stringify(Object.values(seeded), null, 2));
  const names = referencedGlobals(Object.values(seeded));
  if (names.size) {
    const globals = JSON.parse(await fs.readFile(path.join(source, 'global_env_vars.json'), 'utf8'));
    const copied = Object.fromEntries([...names].map((name) => {
      assert.ok(globals[name], `A seeded model uses the global variable ${name}, which ${seedFrom} does not have.`);
      return [name, globals[name]];
    }));
    await fs.writeFile(path.join(target, 'global_env_vars.json'), JSON.stringify(copied, null, 2));
  }
  return seeded;
}

class Flujo {
  constructor(baseUrl) { this.baseUrl = baseUrl; }

  async api(route, body, method = body === undefined ? 'GET' : 'POST') {
    const url = new URL(route, this.baseUrl);
    url.searchParams.set('workspace', 'default-workspace');
    const response = await fetch(url, { method, redirect: 'error', signal: AbortSignal.timeout(600_000),
      headers: body === undefined ? {} : { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const text = await response.text();
    if (!response.ok) throw new Error(`${method} ${route} returned ${response.status}: ${text.slice(0, 400)}`);
    return text ? JSON.parse(text) : undefined;
  }

  /** Runs one comparison to its end. `onProgress` may cancel it by returning 'cancel'. */
  async compare(input, onProgress) {
    const id = randomUUID();
    await this.api('/api/harness/comparisons', { id, input });
    for (;;) {
      await delay(POLL_MS);
      const comparison = await this.api(`/api/harness/comparisons/${id}`);
      if (comparison.status !== 'running') return comparison;
      if (onProgress?.(comparison) === 'cancel') {
        await this.api(`/api/harness/comparisons/${id}`, undefined, 'DELETE').catch(() => undefined);
        return { ...(await this.api(`/api/harness/comparisons/${id}`)), stoppedByRunner: true };
      }
    }
  }
}

/** A model's labelled OpenRouter stand-in, only when an OpenRouter credential was named: the runner never pays for one on its own. */
export function standInOf(spec, seeded) {
  return spec.standIn && seeded.openrouter
    ? { ...spec, ...spec.standIn, provider: 'openrouter', standInFor: spec.label, standIn: undefined } : undefined;
}

/** What a seeded entry lends its clones: how to reach the provider, never one model's own settings. */
const CONNECTION_FIELDS = ['provider', 'adapter', 'ApiKey', 'baseUrl', 'azureApiVersion'];

export function modelEntry(spec, id, seeded) {
  const base = { id, name: spec.name, displayName: spec.label, provider: spec.provider };
  if (spec.provider === 'ollama') return { ...base, adapter: 'openai', ApiKey: '', baseUrl: `${spec.baseUrl.replace(/\/$/, '')}/v1` };
  if (spec.provider === 'stub') return { ...base, provider: 'openai', adapter: 'openai', ApiKey: STUB_KEY, baseUrl: spec.baseUrl };
  const copy = seeded[spec.provider];
  if (!copy) return undefined;
  // The encrypted key stays as stored. Temperature, effort, reply and window sizes belong to the
  // seeded model, so a clone runs at its own model's defaults unless its tier says otherwise.
  const connection = Object.fromEntries(CONNECTION_FIELDS.filter((field) => copy[field] !== undefined).map((field) => [field, copy[field]]));
  return { ...connection, ...base, supportsTools: true, ...(spec.reasoningEffort ? { reasoningEffort: spec.reasoningEffort } : {}) };
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

/** The local tier runs on this computer; its window check never talks to another host. */
export function localOllamaUrl(baseUrl) {
  const url = new URL('/api/show', baseUrl);
  assert.ok(LOOPBACK_HOSTS.has(url.hostname) && url.protocol === 'http:', `The local tier must run on this computer, not ${url.host}.`);
  return url;
}

/** Ollama's window is the Modelfile's num_ctx; FLUJO never sets one. Below 200k the tier is not run. */
async function localWindow(spec) {
  try {
    const response = await fetch(localOllamaUrl(spec.baseUrl), { method: 'POST', body: JSON.stringify({ model: spec.name }), signal: AbortSignal.timeout(20_000) });
    if (!response.ok) return { ok: false, reason: `Ollama does not have ${spec.name} (${response.status}); the official weights need the owner's OK to download.` };
    const shown = await response.json();
    const numCtx = Number(/num_ctx\s+(\d+)/.exec(shown.parameters ?? '')?.[1] ?? 0);
    return numCtx >= MIN_LOCAL_WINDOW
      ? { ok: true, window: numCtx }
      : { ok: false, reason: `Window ${numCtx || 'not set (Ollama default)'} is below ${MIN_LOCAL_WINDOW}; set num_ctx ${MIN_LOCAL_WINDOW} or more in its Modelfile.` };
  } catch (error) {
    return { ok: false, reason: `Ollama is not reachable at ${spec.baseUrl}: ${error.message}` };
  }
}

const probeInput = (flowId, modelId) => ({ name: 'Sign-in check', maxModelCallsPerCase: 2,
  variants: [{ flowId, modelId }], cases: [{ id: 'ready', input: 'Reply with the word ready.', required: ['ready'] }] });

const reportedUsd = (result) => (result?.cost?.calls?.['provider-reported'] ? result.cost.usd ?? 0 : 0);

async function prepareModel(flujo, spec, seeded, budget, log) {
  const id = `eval-${randomUUID().slice(0, 8)}`;
  const route = routeGroup(spec.provider, modelEntry(spec, id, seeded)?.adapter);
  const notRun = (reason) => {
    const fallback = standInOf(spec, seeded);
    const why = spec.standIn && !fallback ? `${reason} Its OpenRouter stand-in runs only with --credential openrouter=MODEL_ID.` : reason;
    log(`  ${spec.label}: not run. ${why}${fallback ? ` Using ${fallback.label}.` : ''}`);
    return fallback
      ? prepareModel(flujo, fallback, seeded, budget, log).then((prepared) => ({ ...prepared, notRunReason: reason }))
      : { spec, route, status: 'not-run', reason: why };
  };
  const refused = hostLoginProblem(spec, seeded);
  if (refused) return notRun(refused);
  if (spec.provider === 'ollama') {
    const window = await localWindow(spec);
    if (!window.ok) return notRun(window.reason);
  }
  const entry = modelEntry(spec, id, seeded);
  if (!entry) return notRun(`No ${spec.provider} credential was given (--credential ${spec.provider}=MODEL_ID).`);
  try {
    await flujo.api('/api/model', entry);
  } catch (error) {
    return notRun(`FLUJO refused the model entry: ${error.message}`.slice(0, 400));
  }
  const probe = await flujo.compare(probeInput(FLOW_IDS.basic, id));
  const result = probe.results?.[0];
  budget.spent += reportedUsd(result);
  if (result?.status === 'error') return notRun(`Sign-in check failed: ${result.error?.message ?? probe.error ?? probe.status}`.slice(0, 400));
  if (spec.provider === 'openrouter' && !result?.cost?.calls?.['provider-reported']) {
    return notRun('OpenRouter did not report the price of the sign-in check, so the round could not keep to --max-usd.');
  }
  for (const flow of subagentFlows(id)) await flujo.api('/api/flow', flow);
  log(`  ${spec.label}: ready (${result?.reportedModels?.join(', ') || spec.name}${entry.reasoningEffort ? `, effort ${entry.reasoningEffort}` : ''})`);
  return { spec, id, route, status: 'ready' };
}

/** Runs `work` on every item, at most `size` at a time, keeping the items' order in the results. */
async function inPool(items, size, work) {
  const results = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await work(items[index]);
    }
  }));
  return results;
}

function selectModels(tiersFile, tiers) {
  const known = JSON.parse(readFileSync(tiersFile, 'utf8')).tiers;
  return tiers.flatMap((tier) => {
    assert.ok(known[tier], `Unknown tier ${tier}; known: ${Object.keys(known).join(', ')}`);
    return known[tier].models.map((model) => {
      for (const asked of [model, ...(model.standIn ? [{ ...model, ...model.standIn, provider: 'openrouter' }] : [])]) {
        const problem = claudeModelProblem(asked);
        assert.ok(!problem, problem);
      }
      return { ...model, tier, repeats: known[tier].repeats };
    });
  });
}

/** OpenRouter-reported dollars so far, counting the comparisons still running. */
const budgetUsed = (budget) => budget.spent + [...budget.running.values()].reduce((sum, usd) => sum + usd, 0);

export async function runModel(flujo, caseSet, prepared, options, budget, log) {
  const pauseBaseMs = Number(options['retry-pause-seconds'] ?? 30) * 1000;
  const results = [];
  const comparisons = [];
  const repeats = Number(options.repeats ?? prepared.spec.repeats ?? 3);
  let status = 'measured';
  for (const flow of flowsOf(caseSet, options.groups)) {
    const cases = comparisonCases(caseSet, flow, { groups: options.groups });
    for (let repeat = 1; repeat <= repeats && status === 'measured'; repeat++) {
      let pending = cases;
      let waitedMs = 0;
      const attempts = new Map();
      while (pending.length) {
        if (budget.stopped) return { results, comparisons, status: 'partial', reason: `The round stopped at $${budgetUsed(budget).toFixed(2)} (--max-usd ${budget.max}).` };
        const comparison = await flujo.compare({
          name: `${caseSet.name} ${flow} ${prepared.spec.label} #${repeat}`, maxModelCallsPerCase: MAX_MODEL_CALLS_PER_CASE,
          variants: [{ flowId: flowIdFor(flow, prepared.id), modelId: prepared.id, label: prepared.spec.label, ...(options.guidance ? { guidance: options.guidance } : {}) }], cases: pending,
        }, (running) => {
          budget.running.set(prepared.id, running.results.reduce((sum, item) => sum + reportedUsd(item), 0));
          return budget.stopped || budgetUsed(budget) > budget.max || running.results.some(hitUsageLimit) ? 'cancel' : undefined;
        });
        budget.running.delete(prepared.id);
        comparisons.push(comparison.id);
        const retrying = [];
        for (const item of comparison.results) {
          budget.spent += reportedUsd(item);
          if (hitUsageLimit(item)) continue;
          const attempt = (attempts.get(item.caseId) ?? 0) + 1;
          attempts.set(item.caseId, attempt);
          if (outsideError(item) && attempt <= OUTSIDE_RETRIES) retrying.push(item.caseId);
          else results.push({ ...item, repeat, attempts: attempt });
        }
        if (budget.stopped || budgetUsed(budget) > budget.max) {
          if (!budget.stopped) log(`  OpenRouter-reported cost reached $${budgetUsed(budget).toFixed(2)}, above --max-usd ${budget.max}: stopping the round.`);
          budget.stopped = true;
          return { results, comparisons, status: 'partial', reason: `The round stopped at $${budgetUsed(budget).toFixed(2)} (--max-usd ${budget.max}).` };
        }
        const done = new Set(results.filter((item) => item.repeat === repeat).map((item) => item.caseId));
        pending = pending.filter((item) => !done.has(item.id));
        if (!pending.length) break;
        if (pending.every((item) => retrying.includes(item.id))) {
          const pause = pauseBaseMs * 2 ** (Math.max(...retrying.map((id) => attempts.get(id))) - 1);
          log(`  ${prepared.spec.label}: ${retrying.length} case(s) errored for an outside reason; trying again in ${pause / 1000} s.`);
          await delay(pause);
          continue;
        }
        const wait = Number(options['limit-wait-minutes'] ?? 15) * 60_000;
        if (waitedMs + wait > Number(options['max-limit-hours'] ?? 6) * 3_600_000) {
          status = 'partial';
          log(`  ${prepared.spec.label}: still at its usage limit after ${Math.round(waitedMs / 60_000)} min; keeping the results so far.`);
          break;
        }
        log(`  ${prepared.spec.label}: usage limit reached; waiting ${wait / 60_000} min before the ${pending.length} remaining cases.`);
        await delay(wait);
        waitedMs += wait;
      }
    }
  }
  return { results, comparisons, status, ...(status === 'partial' ? { reason: 'Usage limit did not reset in time.' } : {}) };
}

async function launchFlujo(data, mode, log) {
  const lines = [];
  const code = await drive(['launch', '--mode', mode, '--data-dir', data], (line) => { lines.push(String(line)); log(line); });
  assert.ok(!code, 'flujo-drive launch failed');
  const ready = lines.map((line) => /Ready: (\S+)/.exec(line)?.[1]).find(Boolean);
  assert.ok(ready, 'flujo-drive did not report the address of the instance');
  return new Flujo(ready);
}

async function round(options) {
  const log = (line) => console.log(line);
  assert.ok(options.guidance === undefined || ['full', 'light'].includes(options.guidance), '--guidance must be full or light');
  const caseSet = loadCaseSet(options['case-set']);
  options.groups = options.groups?.split(',');
  const commit = git(['rev-parse', 'HEAD']);
  const out = resultsFolder(options.out, commit);
  await fs.mkdir(out, { recursive: true });
  const data = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-harness-eval-'));
  const credentials = new Map(options.credential.map((pair) => pair.split('=', 2)));
  const seeded = await seedCredentials(options['seed-from'], credentials, data);
  const mcp = await startStubMcp(serverTools(caseSet));
  const oracle = options.stub ? await startOracleModel(caseSet.cases.map((item) => comparisonCases(caseSet, item.flow).find((filled) => filled.id === item.id))) : undefined;
  const startedAt = new Date().toISOString();
  let flujo;
  try {
    flujo = await launchFlujo(data, options.mode ?? 'dev', log);
    const encryption = await flujo.api('/api/encryption/secure', { action: 'check_initialized' }).catch(() => ({}));
    if (!encryption.initialized) await flujo.api('/api/encryption/secure', { action: 'initialize_default' });
    await flujo.api('/api/storage', { key: 'speech_settings', value: { onboarding: { completed: true }, telemetry: { enabled: false } } }).catch(() => undefined);
    await flujo.api('/api/mcp/servers', { name: SERVER_NAME, transport: 'streamable', serverUrl: mcp.url, disabled: false });
    const listed = await flujo.api(`/api/mcp/servers/${SERVER_NAME}/tools`);
    assert.equal(listed.tools?.length, caseSet.tools.length,
      `FLUJO lists ${listed.tools?.length ?? 0} of the eval server's ${caseSet.tools.length} tools${listed.error ? `: ${listed.error}` : ''}.`);

    const specs = options.stub
      ? [{ label: 'Oracle stand-in (dry run)', provider: 'stub', name: 'oracle', baseUrl: oracle.baseUrl, tier: 'stub', repeats: 1 }]
      : selectModels(options.tiers ? path.resolve(options['tiers-file'] ?? path.join(HERE, 'tiers.json')) : assert.fail('--tiers or --stub is required'),
        options.tiers.split(',')).map((spec) => (options['seed-reasoning'] ? { ...spec, reasoningEffort: options['seed-reasoning'] } : spec));
    const placeholder = `eval-placeholder-${randomUUID().slice(0, 8)}`;
    // Nothing answers the placeholder, so a step a comparison leaves on it fails, in the dry run too.
    await flujo.api('/api/model', modelEntry({ label: 'placeholder', provider: 'stub', name: 'placeholder', baseUrl: 'http://127.0.0.1:9/v1' }, placeholder, seeded));
    for (const flow of evalFlows(caseSet, placeholder)) await flujo.api('/api/flow', flow);

    const budget = { max: Number(options['max-usd'] ?? 20), spent: 0, running: new Map(), stopped: false };
    const parallel = Number(options.parallel ?? 1);
    assert.ok(Number.isInteger(parallel) && parallel >= 1, '--parallel must be a whole number, 1 or more');
    const prepared = [];
    for (const spec of specs) {
      log(`\n${spec.tier}: ${spec.label}`);
      prepared.push({ tier: spec.tier, ...(await prepareModel(flujo, spec, seeded, budget, log)) });
    }
    const comparisons = [];
    const rows = await inPool(prepared, parallel, async (model) => {
      const meta = { label: model.spec.label, tier: model.tier, provider: model.spec.provider, model: model.spec.name,
        route: model.route, ...(model.spec.standInFor ? { standInFor: model.spec.standInFor, standInReason: model.notRunReason } : {}) };
      if (model.status !== 'ready') return { ...meta, status: 'not-run', reason: model.reason };
      if (budget.stopped) return { ...meta, status: 'not-run', reason: 'The round stopped at its cost limit.' };
      log(`\n${model.spec.label}: measuring`);
      const measured = await runModel(flujo, caseSet, model, options, budget, log);
      comparisons.push(...measured.comparisons);
      const row = { ...meta, status: measured.status, ...(measured.reason ? { reason: measured.reason } : {}),
        repeats: Number(options.repeats ?? model.spec.repeats ?? 3), resultsFile: `results-${model.id}.json`, ...modelRow(measured.results) };
      log(`  ${model.spec.label}: pass rate ${((passRate(row) ?? 0) * 100).toFixed(1)}% over ${measured.results.length} runs`);
      await fs.writeFile(path.join(out, `results-${model.id}.json`), JSON.stringify(measured.results, null, 2));
      return row;
    });
    const summary = {
      kind: 'harness-eval-summary', version: 1, caseSet: caseSet.name, caseSetVersion: caseSet.version,
      label: options.label ?? (options.stub ? 'dry run' : 'round'), mode: options.stub ? 'stub' : 'comparison',
      flujoMode: options.mode ?? 'dev', parallel,
      ...(options.guidance ? { guidance: options.guidance } : {}),
      commit, dirty: git(['status', '--porcelain']).length > 0, startedAt, finishedAt: new Date().toISOString(),
      groups: options.groups ?? Object.keys(caseSet.groups), mcpCallsReachingServer: mcp.calls(),
      openRouterReportedUsd: budget.spent, comparisons, models: rows,
    };
    validateSummary(summary);
    await fs.writeFile(path.join(out, 'summary.json'), JSON.stringify(summary, null, 2));
    log(`\nSummary: ${path.join(out, 'summary.json')}`);
    if (options.stub) {
      const failing = rows.flatMap((row) => Object.entries(row.cases ?? {}).filter(([, item]) => item.passed < item.runs).map(([id]) => id));
      assert.deepEqual(failing, [], `The dry run expects every case to pass; these did not: ${failing.join(', ')}`);
      assert.equal(mcp.calls(), 0, 'A tool call reached the stand-in MCP server; comparisons must answer from the case.');
      log('Dry run: every case passed, and no tool call reached the MCP server.');
    }
    return summary;
  } finally {
    if (flujo && !options.keep) await drive(['stop'], log).catch((error) => log(`Could not stop FLUJO: ${error.message}`));
    await mcp.close();
    await oracle?.close();
    if (!options.keep) await fs.rm(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }).catch(() => undefined);
  }
}

/** Two rows of one run share every count; the results file a row came from is found by them. */
const sameCounts = (fresh, row) => Object.keys(fresh.groups).length === Object.keys(row.groups ?? {}).length
  && Object.entries(row.groups ?? {}).every(([group, item]) => ['passed', 'failed', 'runs'].every((key) => fresh.groups[group]?.[key] === item[key]));

/**
 * A summary with each measured row counted again from its results file, so errors are told
 * apart by today's rules: an outside error has no verdict. Summaries from before rows named
 * their file are matched by their counts. A row with no file keeps its old counts.
 */
export function loadForCompare(file) {
  const summary = validateSummary(JSON.parse(readFileSync(file, 'utf8')));
  const folder = path.dirname(path.resolve(file));
  const runs = readdirSync(folder).filter((name) => /^results-.+\.json$/.test(name))
    .map((name) => ({ name, row: modelRow(JSON.parse(readFileSync(path.join(folder, name), 'utf8'))) }));
  const used = new Set();
  const models = summary.models.map((row) => {
    if (row.status === 'not-run') return row;
    const match = runs.find((run) => !used.has(run.name) && (row.resultsFile ? run.name === row.resultsFile : sameCounts(run.row, row)));
    if (!match) return row;
    used.add(match.name);
    return { ...row, ...match.row, rescored: true };
  });
  return { ...summary, models };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const options = parseArgs(process.argv.slice(2));
  if (options.compare) {
    const [before, after] = options.compare.map(loadForCompare);
    const problems = comparisonProblems(before, after, { allowCommit: options['allow-commit'] });
    if (problems.length) {
      console.error(`These two summaries do not compare:\n- ${problems.join('\n- ')}`);
      process.exitCode = 1;
    } else console.log(compareSummaries(before, after));
  } else {
    round(options).catch((error) => { console.error(error.stack ?? error.message); process.exitCode = 1; });
  }
}
