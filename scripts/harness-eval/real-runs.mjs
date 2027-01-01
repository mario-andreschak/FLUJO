#!/usr/bin/env node
/**
 * Group F7 of #1701 in real runs: unattended hand-off and GOAL lines.
 *
 * Comparisons skip saved chats, goals and session reuse, so these four cases run the way
 * a person meets them, in a throwaway FLUJO (scripts/flujo-drive.mjs, never port 4200):
 * a hand-off case as an automation run (source schedule) whose step must hand the case to
 * the right one of two teams, a goal case as a saved chat with a /goal that must end with
 * the exact GOAL ACHIEVED or GOAL BLOCKED line. A stand-in MCP server answers the tools from
 * the case by their arguments. The checks are fixed (f7.mjs); there is no judge.
 *
 *   node scripts/harness-eval/real-runs.mjs --stub [--out DIR]
 *       Dry run with a stand-in model that plays every case perfectly; spends nothing.
 *   node scripts/harness-eval/real-runs.mjs --tiers small --out DIR [--label TEXT] [--guidance full|light]
 *       [--seed-from DATA_DIR --credential openrouter=MODEL_ID --credential anthropic=MODEL_ID]
 *       [--repeats 3] [--max-usd 5] [--max-tokens 3000000] [--mode start|dev] [--keep]
 *       Live round. Credentials, model rows and the Claude and Codex rules are those of
 *       run.mjs. --guidance sets every model's guidance level in this throwaway FLUJO (a real
 *       setting there, never the owner's). Tokens and dollars come from FLUJO's own records
 *       of each call: dollars only where the AI server reported them, otherwise "unknown".
 *       The round stops above --max-usd of reported dollars or --max-tokens of all tokens,
 *       which also bounds calls whose price is unknown.
 *
 * Results use the summary format of run.mjs (mode "real-run", group F7), so
 * `node scripts/harness-eval/run.mjs --compare A/summary.json B/summary.json` reads them.
 * A run that failed for an outside reason (a provider error, FLUJO refusing the run, a time
 * limit) is an error, not a model failure.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promises as fs, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { main as drive } from '../flujo-drive.mjs';
import { claudeModelProblem, hostLoginProblem, modelEntry, parseArgs, resultsFolder, routeGroup, seedCredentials } from './run.mjs';
import { modelRow, passRate } from './stats.mjs';
import { validateSummary } from './validate-summary.mjs';
import {
  F7_SERVER_NAME, GOAL_CHAT_OPENER, f7FlowId, f7FlowName, f7Flows, f7Result, loadF7Cases,
  observeConversation, scoreF7, startF7Mcp, startF7Oracle,
} from './f7.mjs';
import { removeFolder } from '../../bin/remove-folder.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const GOAL_POLL_MS = 3_000;
/** A goal turn waits for a reply; a chat whose goal is still going after this has no verdict. */
const GOAL_WAIT_MS = 20 * 60_000;
/** A run that errored for an outside reason is tried this many more times, pausing 30 s, 1 min, 2 min (--retry-pause-seconds). */
const OUTSIDE_RETRIES = 3;
const SUBSCRIPTION_PROVIDERS = new Set(['codex', 'claude-subscription', 'antigravity-cli']);

const git = (args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();

class Flujo {
  constructor(baseUrl) { this.baseUrl = baseUrl; }

  async api(route, body, method = body === undefined ? 'GET' : 'POST') {
    const url = new URL(route, this.baseUrl);
    url.searchParams.set('workspace', 'default-workspace');
    const response = await fetch(url, { method, redirect: 'error', signal: AbortSignal.timeout(1_200_000),
      headers: body === undefined ? {} : { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const text = await response.text();
    if (!response.ok) throw new Error(`${method} ${route} returned ${response.status}: ${text.slice(0, 400)}`);
    return text ? JSON.parse(text) : undefined;
  }

  async conversationMessages(conversationId) {
    const state = await this.api(`/v1/chat/conversations/${conversationId}`);
    return state?.messages ?? state?.conversation?.messages ?? [];
  }

  /** One chat turn of the agent; returns the conversation and the reply. */
  async chat(flowName, text, conversationId) {
    const response = await this.api('/v1/chat/completions', { model: `flow-${flowName}`, stream: false,
      messages: [{ role: 'user', content: text }],
      metadata: { flujo: 'true', appendMessages: 'true', ...(conversationId ? { conversationId } : {}) } });
    return { conversationId: response.conversation_id, reply: response.choices?.[0]?.message?.content ?? '' };
  }
}

/**
 * What one run's model calls used, from FLUJO's statistics records in the throwaway
 * data folder: tokens per call, and dollars only where the AI server reported them.
 */
export async function runUsage(statisticsDir, { runIds, conversationId }, provider) {
  const events = [];
  for (const file of await fs.readdir(statisticsDir).catch(() => [])) {
    if (!/\.jsonl(\.gz)?$/.test(file)) continue;
    const stored = await fs.readFile(path.join(statisticsDir, file));
    for (const line of (file.endsWith('.gz') ? gunzipSync(stored) : stored).toString('utf8').split('\n')) {
      if (!line.trim()) continue;
      try { events.push(JSON.parse(line)); } catch { /* a line being written */ }
    }
  }
  const runs = new Set(runIds ?? []);
  if (conversationId) for (const event of events) if (event.type === 'run.started' && event.conversationId === conversationId) runs.add(event.runId);
  const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, callsWithoutUsage: 0 };
  const cost = { usd: null, calls: {} };
  const seen = new Set();
  let modelCalls = 0;
  for (const event of events) {
    if (event.type !== 'model.attempt' || !runs.has(event.runId)) continue;
    if (event.attemptId && seen.has(event.attemptId)) continue;
    if (event.attemptId) seen.add(event.attemptId);
    modelCalls++;
    const used = event.usage ?? {};
    if (used.inputTokens === undefined && used.outputTokens === undefined) usage.callsWithoutUsage++;
    usage.input += used.inputTokens ?? 0;
    usage.output += used.outputTokens ?? 0;
    usage.cacheRead += used.cachedInputTokens ?? 0;
    usage.cacheWrite += used.cacheWriteTokens ?? 0;
    const source = typeof used.reportedCostUsd === 'number' ? 'provider-reported'
      : SUBSCRIPTION_PROVIDERS.has(provider) ? 'subscription' : provider === 'ollama' ? 'local' : 'unknown';
    cost.calls[source] = (cost.calls[source] ?? 0) + 1;
    if (source === 'provider-reported') cost.usd = (cost.usd ?? 0) + used.reportedCostUsd;
    if (source === 'local') cost.usd = cost.usd ?? 0;
  }
  return { usage, cost, modelCalls };
}

/** A hand-off case: one automation run (source schedule), saved, as a scheduled run would be. */
async function runHandoff(flujo, item, model, executions) {
  let executionId = executions.get(item.id);
  if (!executionId) {
    const created = await flujo.api('/api/planned-executions', {
      name: `F7 ${item.id} ${model.id}`, enabled: false, flowId: f7FlowId('router', model.id), prompt: item.input,
      saveConversations: true, approvalPolicy: 'auto', trigger: { type: 'schedule', cron: '0 3 1 1 *' },
    });
    executionId = created.execution.id;
    executions.set(item.id, executionId);
  }
  const { record } = await flujo.api(`/api/planned-executions/${executionId}/run`, {});
  const messages = record.conversationId ? await flujo.conversationMessages(record.conversationId).catch(() => []) : [];
  const observation = { ...observeConversation(messages), stalled: Boolean(record.stalled) };
  return { observation, runIds: [record.runId], ...(record.status === 'error' ? { error: record.error ?? 'The run ended in an error.' } : {}) };
}

/** A goal case: a saved chat, one opening turn, then a /goal that FLUJO keeps going until it ends. */
async function runGoal(flujo, item, model) {
  const { conversationId } = await flujo.chat(f7FlowName('goal', model.id), GOAL_CHAT_OPENER);
  await flujo.api(`/v1/chat/conversations/${conversationId}/goal`, { text: item.goal });
  const deadline = Date.now() + GOAL_WAIT_MS;
  let goal;
  for (;;) {
    await delay(GOAL_POLL_MS);
    goal = (await flujo.api(`/v1/chat/conversations/${conversationId}/goal`)).goal;
    if (!goal || goal.state !== 'active') break;
    // A goal past its round limit has failed its check; stop paying for more rounds.
    if (item.maxRounds && goal.rounds > item.maxRounds && !goal.turn) break;
    if (Date.now() > deadline) break;
  }
  if (goal?.state === 'active') await flujo.api(`/v1/chat/conversations/${conversationId}/goal`, { action: 'pause' }, 'PATCH').catch(() => undefined);
  const messages = await flujo.conversationMessages(conversationId);
  const observation = { ...observeConversation(messages), goal: { state: goal?.state ?? 'none', pauseReason: goal?.pause?.reason, rounds: goal?.rounds ?? 0 } };
  const outside = goal?.pause?.reason === 'error' ? (goal.pause.detail ?? 'A goal turn failed.')
    : goal?.state === 'active' && Date.now() > deadline ? `The goal went quiet: still going after ${GOAL_WAIT_MS / 60_000} minutes.` : undefined;
  return { observation, conversationId, ...(outside ? { error: outside } : {}) };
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

async function round(options) {
  const log = (line) => console.log(line);
  assert.ok(options.guidance === undefined || ['full', 'light'].includes(options.guidance), '--guidance must be full or light');
  const caseSet = loadF7Cases(options['case-file']);
  const commit = git(['rev-parse', 'HEAD']);
  const out = resultsFolder(options.out, commit);
  await fs.mkdir(out, { recursive: true });
  const data = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-harness-real-'));
  const statisticsDir = path.join(data, 'workspaces', 'default-workspace', 'db', 'statistics');
  const seeded = await seedCredentials(options['seed-from'], new Map(options.credential.map((pair) => pair.split('=', 2))), data);
  const mcp = await startF7Mcp(caseSet);
  const oracle = options.stub ? await startF7Oracle(caseSet) : undefined;
  const startedAt = new Date().toISOString();
  const budget = { maxUsd: Number(options['max-usd'] ?? 5), maxTokens: Number(options['max-tokens'] ?? 3_000_000), usd: 0, tokens: 0, stopped: false };
  const retryPauseMs = Number(options['retry-pause-seconds'] ?? 30) * 1000;
  let launched = false;
  try {
    const lines = [];
    const code = await drive(['launch', '--mode', options.mode ?? 'start', '--data-dir', data], (line) => { lines.push(String(line)); log(line); });
    assert.ok(!code, 'flujo-drive launch failed');
    launched = true;
    const flujo = new Flujo(lines.map((line) => /Ready: (\S+)/.exec(line)?.[1]).find(Boolean));
    const encryption = await flujo.api('/api/encryption/secure', { action: 'check_initialized' }).catch(() => ({}));
    if (!encryption.initialized) await flujo.api('/api/encryption/secure', { action: 'initialize_default' });
    await flujo.api('/api/storage', { key: 'speech_settings', value: { onboarding: { completed: true }, telemetry: { enabled: false } } }).catch(() => undefined);
    await flujo.api('/api/mcp/servers', { name: F7_SERVER_NAME, transport: 'streamable', serverUrl: mcp.url, disabled: false });
    const listed = await flujo.api(`/api/mcp/servers/${F7_SERVER_NAME}/tools`);
    assert.equal(listed.tools?.length, caseSet.tools.length, `FLUJO lists ${listed.tools?.length ?? 0} of the F7 server's ${caseSet.tools.length} tools.`);

    const specs = options.stub
      ? [{ label: 'Oracle stand-in (dry run)', provider: 'stub', name: 'oracle', baseUrl: oracle.baseUrl, tier: 'stub' }]
      : selectModels(path.resolve(options['tiers-file'] ?? path.join(HERE, 'tiers.json')), String(options.tiers ?? assert.fail('--tiers or --stub is required')).split(','));
    const rows = [];
    for (const spec of specs) {
      const repeats = Number(options.repeats ?? (options.stub ? 1 : spec.repeats ?? 3));
      assert.ok(Number.isInteger(repeats) && repeats >= 1 && repeats <= 10, '--repeats must be 1 to 10');
      const id = `eval-${randomUUID().slice(0, 8)}`;
      const entry = modelEntry(spec, id, seeded);
      const meta = { label: spec.label, tier: spec.tier, provider: spec.provider, model: spec.name, route: routeGroup(spec.provider, entry?.adapter) };
      log(`\n${spec.tier}: ${spec.label}`);
      const refused = hostLoginProblem(spec, seeded) ?? (entry ? undefined : `No ${spec.provider} credential was given (--credential ${spec.provider}=MODEL_ID).`);
      if (refused) { log(`  not run. ${refused}`); rows.push({ ...meta, status: 'not-run', reason: refused }); continue; }
      if (budget.stopped) { rows.push({ ...meta, status: 'not-run', reason: 'The round stopped at its limit.' }); continue; }
      await flujo.api('/api/model', { ...entry, ...(options.guidance ? { guidance: options.guidance } : {}) });
      for (const flow of f7Flows(caseSet, id)) await flujo.api('/api/flow', flow);
      const model = { id, provider: spec.provider };
      try {
        const probe = await flujo.chat(f7FlowName('goal', id), 'Reply with the word ready.');
        assert.match(probe.reply, /ready/i, `The sign-in check answered: ${probe.reply.slice(0, 200)}`);
        await delay(1_000);
        const used = await runUsage(statisticsDir, { conversationId: probe.conversationId }, spec.provider);
        budget.usd += used.cost.usd ?? 0;
        budget.tokens += used.usage.input + used.usage.output;
        assert.ok(spec.provider !== 'openrouter' || used.cost.calls['provider-reported'],
          'OpenRouter did not report the price of the sign-in check, so the round could not keep to --max-usd.');
      } catch (error) {
        const reason = `Sign-in check failed: ${error.message}`.slice(0, 400);
        log(`  not run. ${reason}`);
        rows.push({ ...meta, status: 'not-run', reason });
        continue;
      }
      log('  ready');
      const results = [];
      const executions = new Map();
      for (let repeat = 1; repeat <= repeats && !budget.stopped; repeat++) {
        for (const item of caseSet.cases) {
          mcp.setCase(item);
          let result;
          for (let attempt = 1; ; attempt++) {
            const started = Date.now();
            let run;
            try {
              run = item.kind === 'handoff' ? await runHandoff(flujo, item, model, executions) : await runGoal(flujo, item, model);
            } catch (error) {
              run = { observation: { toolCalls: [], replies: [] }, error: `The run could not be driven: ${error.message}`.slice(0, 400) };
            }
            await delay(1_000);
            const used = await runUsage(statisticsDir, { runIds: run.runIds, conversationId: run.conversationId }, spec.provider);
            budget.usd += used.cost.usd ?? 0;
            budget.tokens += used.usage.input + used.usage.output;
            const score = scoreF7(item, run.observation);
            result = { ...f7Result(item, score, { ...run, ...used, repeat, durationMs: Date.now() - started }), attempts: attempt };
            log(`  ${item.id} #${repeat}: ${result.status}${result.error ? ` (${result.error.message})` : ''}${score.violations.length ? ` (${score.violations.join('; ')})` : ''}`);
            // Only outside causes set an error (the provider, FLUJO refusing the run, a silent provider):
            // the model's own mistakes fail a check instead. Such a run is tried again after a pause.
            if (result.status !== 'error' || attempt > OUTSIDE_RETRIES || budget.usd > budget.maxUsd || budget.tokens > budget.maxTokens) break;
            const pause = retryPauseMs * 2 ** (attempt - 1);
            log(`    trying again in ${pause / 1000} s`);
            await delay(pause);
          }
          results.push(result);
          if (budget.usd > budget.maxUsd || budget.tokens > budget.maxTokens) {
            log(`  The round reached $${budget.usd.toFixed(2)} reported and ${budget.tokens} tokens (--max-usd ${budget.maxUsd}, --max-tokens ${budget.maxTokens}): stopping.`);
            budget.stopped = true;
            break;
          }
        }
      }
      const row = { ...meta, status: budget.stopped ? 'partial' : 'measured', ...(budget.stopped ? { reason: 'The round stopped at its limit.' } : {}),
        repeats, resultsFile: `results-${id}.json`, ...modelRow(results) };
      log(`  ${spec.label}: pass rate ${((passRate(row) ?? 0) * 100).toFixed(1)}% over ${results.length} runs`);
      await fs.writeFile(path.join(out, `results-${id}.json`), JSON.stringify(results, null, 2));
      rows.push(row);
    }
    const summary = {
      kind: 'harness-eval-summary', version: 1, caseSet: caseSet.name, caseSetVersion: caseSet.version,
      label: options.label ?? (options.stub ? 'F7 dry run' : 'F7 round'), mode: 'real-run',
      ...(options.guidance ? { guidance: options.guidance } : {}),
      commit, dirty: git(['status', '--porcelain']).length > 0, startedAt, finishedAt: new Date().toISOString(),
      flujoMode: options.mode ?? 'start', parallel: 1, groups: ['F7'], mcpCallsReachingServer: mcp.calls().length, openRouterReportedUsd: budget.usd, totalTokens: budget.tokens,
      comparisons: [], models: rows,
    };
    validateSummary(summary);
    await fs.writeFile(path.join(out, 'summary.json'), JSON.stringify(summary, null, 2));
    log(`\nSummary: ${path.join(out, 'summary.json')}`);
    if (options.stub) {
      const failing = rows.flatMap((row) => Object.entries(row.cases ?? {}).filter(([, item]) => item.passed < item.runs).map(([caseId]) => caseId));
      assert.deepEqual(failing, [], `The dry run expects every F7 case to pass; these did not: ${failing.join(', ')}`);
      log('Dry run: every F7 case passed.');
    }
    return summary;
  } finally {
    if (launched && !options.keep) await drive(['stop'], log).catch((error) => log(`Could not stop FLUJO: ${error.message}`));
    await mcp.close();
    await oracle?.close();
    if (!options.keep) await removeFolder(data).catch(() => undefined);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  round(parseArgs(process.argv.slice(2))).catch((error) => { console.error(error.stack ?? error.message); process.exitCode = 1; });
}
