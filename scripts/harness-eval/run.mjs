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
 *   node scripts/harness-eval/run.mjs --tiers small,mid,top --out DIR [--label TEXT]
 *       [--seed-from DATA_DIR --credential openrouter=MODEL_ID --credential claude-subscription=MODEL_ID]
 *       [--groups F0,F1] [--repeats N] [--max-usd 20] [--mode dev|start] [--keep] [--guidance full|light]
 *       Live round. --guidance runs every step at that guidance level (#1701), never saved;
 *       run once with full and once with light, then --compare the two summaries. Credentials are copied still encrypted from DATA_DIR (FLUJO's default
 *       encryption only): the named model entry is cloned for each model of that provider,
 *       its key never leaves the file. Codex uses this computer's Codex login as FLUJO does.
 *       Each model is checked first; a failed sign-in or a local window below 200k runs
 *       the model's OpenRouter stand-in (labelled) when an OpenRouter credential was given,
 *       otherwise the model is reported as not run. A usage limit pauses that model and
 *       retries; OpenRouter-reported cost above --max-usd stops the round.
 *   node scripts/harness-eval/run.mjs --compare BEFORE/summary.json AFTER/summary.json
 *       Prints both side by side with a 95% range for "after minus before" per group.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promises as fs, existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { main as drive } from '../flujo-drive.mjs';
import { comparisonCases, flowsOf, loadCaseSet } from './cases.mjs';
import { evalFlows, FLOW_IDS, SERVER_NAME, serverTools } from './flows.mjs';
import { compareSummaries, modelRow, passRate } from './stats.mjs';
import { startOracleModel, startStubMcp, STUB_KEY } from './stubs.mjs';
import { validateSummary } from './validate-summary.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
/** Context length a local model must have; never shrunk for a quick test. */
export const MIN_LOCAL_WINDOW = 200_000;
const MAX_MODEL_CALLS_PER_CASE = 30;
const POLL_MS = 3_000;
const USAGE_LIMIT = /usage limit|rate[ _-]?limit|too many requests|\b429\b|quota|credits? (?:exhausted|depleted)|limit (?:resets|will reset)/i;
const DIRECT_PROVIDERS = new Set(['openai', 'azure', 'openrouter', 'requesty', 'martllm', 'anthropic', 'gemini', 'mistral', 'xai', 'ollama', 'litellm', 'claude-subscription']);

export function parseArgs(argv) {
  const options = { credential: [] };
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    assert.ok(arg.startsWith('--'), `Unexpected argument ${arg}`);
    const key = arg.slice(2);
    if (['stub', 'keep'].includes(key)) { options[key] = true; continue; }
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

export const routeGroup = (provider) => (DIRECT_PROVIDERS.has(provider) ? 'direct' : 'wrapped');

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

/** Copies the encryption key and the named model entries, still encrypted, into the throwaway data folder. */
async function seedCredentials(seedFrom, credentials, data) {
  if (!credentials.size) return {};
  assert.ok(seedFrom, '--credential needs --seed-from');
  const source = dataFolderOf(path.resolve(seedFrom));
  const encryption = JSON.parse(await fs.readFile(path.join(source, 'encryption_key.json'), 'utf8'));
  assert.equal(encryption.encryption_type, 'default', 'Only a data folder with FLUJO\'s default (no password) encryption can be seeded.');
  const models = JSON.parse(await fs.readFile(path.join(source, 'models.json'), 'utf8'));
  const target = path.join(data, 'workspaces', 'default-workspace', 'db');
  await fs.mkdir(target, { recursive: true });
  await fs.copyFile(path.join(source, 'encryption_key.json'), path.join(target, 'encryption_key.json'));
  const seeded = {};
  for (const [provider, id] of credentials) {
    const entry = models.find((model) => model.id === id);
    assert.ok(entry, `Model ${id} is not in ${seedFrom}`);
    assert.equal(entry.provider, provider, `Model ${id} is a ${entry.provider} model, not ${provider}`);
    seeded[provider] = entry;
  }
  await fs.writeFile(path.join(target, 'models.json'), JSON.stringify(Object.values(seeded), null, 2));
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

function modelEntry(spec, id, seeded) {
  const base = { id, name: spec.name, displayName: spec.label, provider: spec.provider };
  if (spec.provider === 'codex') return { ...base, adapter: 'codex-cli', ApiKey: '' };
  if (spec.provider === 'ollama') return { ...base, adapter: 'openai', ApiKey: '', baseUrl: `${spec.baseUrl.replace(/\/$/, '')}/v1` };
  if (spec.provider === 'stub') return { ...base, provider: 'openai', adapter: 'openai', ApiKey: STUB_KEY, baseUrl: spec.baseUrl };
  const copy = seeded[spec.provider];
  if (!copy) return undefined;
  // A clone of the seeded entry: the encrypted key and connection settings stay as stored.
  return { ...copy, ...base, label: undefined };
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

async function prepareModel(flujo, spec, seeded, log) {
  const id = `eval-${randomUUID().slice(0, 8)}`;
  const standIn = () => {
    if (!spec.standIn || !seeded.openrouter) return undefined;
    return { ...spec, ...spec.standIn, provider: 'openrouter', standInFor: spec.label, standIn: undefined };
  };
  if (spec.provider === 'ollama') {
    const window = await localWindow(spec);
    if (!window.ok) {
      const fallback = standIn();
      log(`  ${spec.label}: not run here. ${window.reason}${fallback ? ` Using ${fallback.label}.` : ''}`);
      return fallback ? { ...(await prepareModel(flujo, fallback, seeded, log)), notRunReason: window.reason } : { spec, status: 'not-run', reason: window.reason };
    }
  }
  const entry = modelEntry(spec, id, seeded);
  if (!entry) {
    const reason = `No ${spec.provider} credential was given (--credential ${spec.provider}=MODEL_ID).`;
    const fallback = standIn();
    return fallback ? { ...(await prepareModel(flujo, fallback, seeded, log)), notRunReason: reason } : { spec, status: 'not-run', reason };
  }
  await flujo.api('/api/model', entry);
  const probe = await flujo.compare(probeInput(FLOW_IDS.basic, id));
  const result = probe.results?.[0];
  if (result?.status === 'error') {
    const reason = `Sign-in check failed: ${result.error?.message ?? probe.error ?? probe.status}`.slice(0, 400);
    const fallback = standIn();
    log(`  ${spec.label}: ${reason}${fallback ? ` Using ${fallback.label}.` : ''}`);
    return fallback ? { ...(await prepareModel(flujo, fallback, seeded, log)), notRunReason: reason } : { spec, status: 'not-run', reason };
  }
  log(`  ${spec.label}: ready (${result?.reportedModels?.join(', ') || spec.name})`);
  return { spec, id, status: 'ready' };
}

function selectModels(tiersFile, tiers) {
  const known = JSON.parse(readFileSync(tiersFile, 'utf8')).tiers;
  return tiers.flatMap((tier) => {
    assert.ok(known[tier], `Unknown tier ${tier}; known: ${Object.keys(known).join(', ')}`);
    return known[tier].models.map((model) => ({ ...model, tier, repeats: known[tier].repeats }));
  });
}

async function runModel(flujo, caseSet, prepared, options, budget, log) {
  const results = [];
  const comparisons = [];
  const repeats = Number(options.repeats ?? prepared.spec.repeats ?? 3);
  let status = 'measured';
  for (const flow of flowsOf(caseSet, options.groups)) {
    const cases = comparisonCases(caseSet, flow, { groups: options.groups });
    for (let repeat = 1; repeat <= repeats && status === 'measured'; repeat++) {
      let pending = cases;
      let waitedMs = 0;
      while (pending.length) {
        const comparison = await flujo.compare({
          name: `${caseSet.name} ${flow} ${prepared.spec.label} #${repeat}`, maxModelCallsPerCase: MAX_MODEL_CALLS_PER_CASE,
          variants: [{ flowId: FLOW_IDS[flow], modelId: prepared.id, label: prepared.spec.label, ...(options.guidance ? { guidance: options.guidance } : {}) }], cases: pending,
        }, (running) => {
          const spent = running.results.reduce((sum, item) => sum + (item.cost?.calls?.['provider-reported'] ? item.cost.usd ?? 0 : 0), 0);
          return budget.spent + spent > budget.max || running.results.some(hitUsageLimit) ? 'cancel' : undefined;
        });
        comparisons.push(comparison.id);
        const finished = comparison.results.filter((item) => !hitUsageLimit(item));
        for (const item of finished) {
          if (item.cost?.calls?.['provider-reported']) budget.spent += item.cost.usd ?? 0;
          results.push({ ...item, repeat });
        }
        if (budget.spent > budget.max) {
          log(`  OpenRouter-reported cost reached $${budget.spent.toFixed(2)}, above --max-usd ${budget.max}: stopping the round.`);
          budget.stopped = true;
          return { results, comparisons, status: 'partial', reason: `Stopped at $${budget.spent.toFixed(2)} (--max-usd ${budget.max}).` };
        }
        const done = new Set(finished.map((item) => item.caseId));
        pending = pending.filter((item) => !done.has(item.id));
        if (!pending.length) break;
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
        options.tiers.split(','));
    const placeholder = `eval-placeholder-${randomUUID().slice(0, 8)}`;
    await flujo.api('/api/model', modelEntry({ label: 'placeholder', provider: 'stub', name: 'placeholder', baseUrl: oracle?.baseUrl ?? 'http://127.0.0.1:9/v1' }, placeholder, seeded));
    for (const flow of evalFlows(caseSet, placeholder)) await flujo.api('/api/flow', flow);

    const budget = { max: Number(options['max-usd'] ?? 20), spent: 0, stopped: false };
    const rows = [];
    const comparisons = [];
    for (const spec of specs) {
      log(`\n${spec.tier}: ${spec.label}`);
      const prepared = budget.stopped ? { spec, status: 'not-run', reason: 'The round stopped at its cost limit.' } : await prepareModel(flujo, spec, seeded, log);
      const meta = { label: prepared.spec.label, tier: spec.tier, provider: prepared.spec.provider, model: prepared.spec.name,
        route: routeGroup(prepared.spec.provider), ...(prepared.spec.standInFor ? { standInFor: prepared.spec.standInFor, standInReason: prepared.notRunReason } : {}) };
      if (prepared.status !== 'ready') {
        rows.push({ ...meta, status: 'not-run', reason: prepared.reason });
        continue;
      }
      const measured = await runModel(flujo, caseSet, prepared, options, budget, log);
      comparisons.push(...measured.comparisons);
      const row = { ...meta, status: measured.status, ...(measured.reason ? { reason: measured.reason } : {}),
        repeats: Number(options.repeats ?? prepared.spec.repeats ?? 3), ...modelRow(measured.results) };
      rows.push(row);
      log(`  pass rate ${((passRate(row) ?? 0) * 100).toFixed(1)}% over ${measured.results.length} runs`);
      await fs.writeFile(path.join(out, `results-${prepared.id}.json`), JSON.stringify(measured.results, null, 2));
    }
    const summary = {
      kind: 'harness-eval-summary', version: 1, caseSet: caseSet.name, caseSetVersion: caseSet.version,
      label: options.label ?? (options.stub ? 'dry run' : 'round'), mode: options.stub ? 'stub' : 'comparison',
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

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const options = parseArgs(process.argv.slice(2));
  if (options.compare) {
    const [before, after] = options.compare.map((file) => validateSummary(JSON.parse(readFileSync(file, 'utf8'))));
    console.log(compareSummaries(before, after));
  } else {
    round(options).catch((error) => { console.error(error.stack ?? error.message); process.exitCode = 1; });
  }
}
