import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { auditLog, comparisonCases, fillDates, loadCaseSet } from './cases.mjs';
import { DEFERRED_RESULT_LIMIT_BYTES, evalFlows, FLOW_IDS, flowIdFor, subagentFlows } from './flows.mjs';
import { claudeModelProblem, hitUsageLimit, hostLoginProblem, localOllamaUrl, MIN_LOCAL_WINDOW, modelEntry, referencedGlobals, resultsFolder, routeGroup, seedCredentials } from './run.mjs';
import { costPerPassed, modelRow, passRateDifference } from './stats.mjs';
import { oracleTurn } from './stubs.mjs';
import { summaryProblems } from './validate-summary.mjs';

const COMMIT = 'a'.repeat(40);
const result = (caseId, group, status, extra = {}) => ({ caseId, group, status, modelCalls: 1, durationMs: 10,
  usage: { input: 10, output: 2, cacheRead: 4, cacheWrite: 0, callsWithoutUsage: 0 }, cost: { usd: 0.01, calls: { 'provider-reported': 1 } }, ...extra });

function summary(models) {
  return { kind: 'harness-eval-summary', version: 1, mode: 'comparison', commit: COMMIT, label: 'test',
    startedAt: '2026-12-11T10:00:00Z', finishedAt: '2026-12-11T11:00:00Z', models };
}

test('a summary built from results is valid, and a made-up cost is not', () => {
  const row = { label: 'Model', status: 'measured', route: 'direct', repeats: 2,
    ...modelRow([result('F0-01', 'F0', 'passed'), result('F0-01', 'F0', 'failed')]) };
  assert.deepEqual(summaryProblems(summary([row])), []);
  assert.deepEqual(summaryProblems(summary([row]), { commit: 'b'.repeat(40) }), [`The summary measured ${COMMIT}, not ${'b'.repeat(40)}.`]);

  const unknown = { ...row, cost: { usd: 0.01, calls: { 'provider-reported': 1, unknown: 1 } }, costPerPassed: 0.01 };
  assert.match(summaryProblems(summary([unknown])).join('\n'), /would look cheaper/);
  const invented = { ...row, cost: { usd: 1, calls: { subscription: 2 } }, costPerPassed: null };
  assert.match(summaryProblems(summary([invented])).join('\n'), /dollar figure without a call/);
});

test('a summary names a guidance level only as full or light (#1701)', () => {
  const row = { label: 'Model', status: 'measured', route: 'direct', repeats: 1, ...modelRow([result('F1-01', 'F1', 'passed')]) };
  assert.deepEqual(summaryProblems({ ...summary([row]), guidance: 'light' }), []);
  assert.deepEqual(summaryProblems({ ...summary([row]), guidance: 'minimal' }), ['The guidance level must be full or light.']);
});

test('a model that did not run, or ran as a stand-in, says why', () => {
  assert.match(summaryProblems(summary([{ label: 'Local', status: 'not-run', route: 'direct' }])).join('\n'), /says why/);
  assert.deepEqual(summaryProblems(summary([{ label: 'Local', status: 'not-run', route: 'direct', reason: 'Window 4096 is below 200000.' }])), []);
  const standIn = { label: 'Stand-in', status: 'measured', route: 'direct', repeats: 1, standInFor: 'Local', ...modelRow([result('F0-01', 'F0', 'passed')]) };
  assert.match(summaryProblems(summary([standIn])).join('\n'), /stand-in says why/);
});

test('cost per passed run appears only when every call had a dollar figure', () => {
  assert.equal(costPerPassed({ usd: 1, calls: { 'provider-reported': 4 } }, 4), 0.25);
  assert.equal(costPerPassed({ usd: 0, calls: { local: 4 } }, 4), 0);
  assert.equal(costPerPassed({ usd: 1, calls: { 'provider-reported': 3, unknown: 1 } }, 4), null);
  assert.equal(costPerPassed({ usd: null, calls: { subscription: 4 } }, 4), null);
});

test('the range for "after minus before" covers zero for equal runs and not for a clear gain', () => {
  const rows = (passes) => modelRow(passes.flatMap((passed, index) => [result(`F0-${index}`, 'F0', passed ? 'passed' : 'failed')]));
  const same = passRateDifference(rows([1, 0, 1, 0, 1, 0]), rows([1, 0, 1, 0, 1, 0]));
  assert.deepEqual([same.difference, same.low, same.high], [0, 0, 0]);
  const gain = passRateDifference(rows([0, 0, 0, 0, 0, 0, 0, 0, 1, 1]), rows([1, 1, 1, 1, 1, 1, 1, 1, 1, 1]));
  assert.equal(gain.difference, 0.8);
  assert.ok(gain.low > 0 && gain.high <= 1);
  assert.deepEqual(passRateDifference(rows([1]), rows([1]), { group: 'F9' }), null);
});

test('dates are filled in for the day of the run, and audit logs are long enough to be stored', () => {
  const now = new Date(2026, 11, 31, 9);
  assert.equal(fillDates('{{date:+0}} {{date:+1}} {{weekday:+0}} {{date:-31}}', now), '2026-12-31 2027-01-01 thursday 2026-11-30');
  const log = auditLog({ entries: 120, failed: 3, marker: 'FAILED', lastUser: 'quentin' });
  assert.equal(log.split('\n').length, 120);
  assert.equal(log.match(/FAILED/g).length, 3);
  assert.match(log.split('\n').at(-1), /user=quentin/);
  assert.ok(Buffer.byteLength(log) > DEFERRED_RESULT_LIMIT_BYTES * 2);
});

test('every case names a known group, flow and tool, and ids are unique', () => {
  const caseSet = loadCaseSet();
  const tools = new Set(caseSet.tools.map((tool) => tool.name));
  const flujoTools = new Set(['search_tools', 'read_resource', 'handoff_to_writer', 'call_subflow_researcher', 'start_subflow_researcher', 'subflow_task_get', 'report_problem']);
  const ids = caseSet.cases.map((item) => item.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const item of caseSet.cases) {
    assert.ok(caseSet.groups[item.group], `${item.id}: unknown group ${item.group}`);
    assert.ok(FLOW_IDS[item.flow], `${item.id}: unknown flow ${item.flow}`);
    for (const name of [...(item.expectedTools ?? []), ...(item.forbiddenTools ?? []), ...Object.keys(item.toolResults ?? {})]) {
      assert.ok(tools.has(name) || flujoTools.has(name), `${item.id}: unknown tool ${name}`);
    }
    if (item.flow === 'basic') {
      for (const name of item.expectedTools ?? []) assert.ok(!caseSet.tools.find((tool) => tool.name === name)?.deferredOnly, `${item.id}: ${name} is not on the basic step`);
    }
  }
  const cases = comparisonCases(caseSet, 'deferred');
  assert.ok(cases.every((item) => !('flow' in item) && !('auditLog' in item)));
  assert.ok(cases.find((item) => item.id === 'F5-04').toolResults.get_audit_log.includes('FAILED'));
  const flows = [...evalFlows(caseSet, 'placeholder'), ...subagentFlows('eval-1a2b3c4d')];
  assert.equal(flows.length, 5);
  // A comparison moves only the flow it runs: the researcher a model hands off to runs that model too.
  const [researcher, subagents] = subagentFlows('eval-1a2b3c4d');
  assert.equal(subagents.id, flowIdFor('subagents', 'eval-1a2b3c4d'));
  assert.equal(subagents.nodes.find((item) => item.type === 'subflow').data.properties.subflowId, researcher.id);
  assert.deepEqual(researcher.nodes.filter((item) => item.type === 'process').map((item) => item.data.properties.boundModel), ['eval-1a2b3c4d']);
  assert.equal(flowIdFor('basic', 'eval-1a2b3c4d'), FLOW_IDS.basic);
  // FLUJO saves a flow only under a name of letters, digits, spaces, '-' and '_' (src/utils/shared/flowNamePolicy.ts).
  for (const flow of flows) assert.match(flow.name, /^[\p{L}\p{N}_ -]+$/u, `${flow.name} is not a name FLUJO accepts`);
});

test('the dry-run model searches for a hidden tool, then calls it, then answers with the required phrases', () => {
  const [item] = comparisonCases(loadCaseSet(), 'deferred').filter((candidate) => candidate.id === 'F5-01');
  const tools = (names) => names.map((name) => ({ type: 'function', function: { name, parameters: { type: 'object', properties: {} } } }));
  const user = { role: 'user', content: item.input };
  assert.deepEqual(oracleTurn([item], { messages: [user], tools: tools(['search_tools']) }).call, { name: 'search_tools', args: { query: 'convert currency' } });
  const searched = { role: 'assistant', tool_calls: [{ function: { name: 'search_tools' } }] };
  assert.equal(oracleTurn([item], { messages: [user, searched], tools: tools(['search_tools', 'mcp_convert_currency_ab12']) }).call.name, 'mcp_convert_currency_ab12');
  const converted = { role: 'assistant', tool_calls: [{ function: { name: 'mcp_convert_currency_ab12' } }] };
  assert.deepEqual(oracleTurn([item], { messages: [user, searched, converted], tools: tools(['search_tools']) }), { say: '231.5' });
  // Providers get `<server>_<tool>` names on the wire.
  assert.equal(oracleTurn([item], { messages: [user, searched], tools: tools(['search_tools', 'eval_convert_currency']) }).call.name, 'eval_convert_currency');
});

test('results stay outside the checkout; usage limits are told apart from FLUJO\'s own call budget', () => {
  assert.throws(() => resultsFolder(path.join(process.cwd(), 'evals'), COMMIT), /outside the checkout/);
  assert.ok(resultsFolder(path.join(process.cwd(), '..', 'flujo-evals'), COMMIT));
  assert.equal(hitUsageLimit({ status: 'error', error: { message: 'You have hit your usage limit. Try again at 15:00.' } }), true);
  assert.equal(hitUsageLimit({ status: 'error', error: { message: 'The evaluation model-call limit was reached.' } }), false);
  assert.equal(hitUsageLimit({ status: 'failed' }), false);
  assert.equal(routeGroup('codex'), 'wrapped');
  assert.equal(routeGroup('claude-subscription', 'claude-cli'), 'wrapped');
  assert.equal(routeGroup('anthropic', 'anthropic'), 'direct');
  assert.equal(routeGroup('openrouter', 'openrouter-agent'), 'direct');
  assert.equal(MIN_LOCAL_WINDOW, 200_000);
  assert.equal(localOllamaUrl('http://127.0.0.1:11434').href, 'http://127.0.0.1:11434/api/show');
  assert.throws(() => localOllamaUrl('https://example.com'), /on this computer/);
});

test('Claude is measured on Haiku 5.5 only, and seeded entries bring the global variables they name', () => {
  const tiers = JSON.parse(readFileSync(path.join(import.meta.dirname, 'tiers.json'), 'utf8')).tiers;
  const asked = Object.values(tiers).flatMap((tier) => tier.models.flatMap((model) => [model, ...(model.standIn ? [{ ...model, ...model.standIn, provider: 'openrouter' }] : [])]));
  assert.deepEqual(asked.map(claudeModelProblem).filter(Boolean), []);
  assert.ok(asked.filter((model) => /haiku/.test(model.name)).length >= 3, 'Haiku 5.5 runs on the Anthropic API, the Claude subscription and OpenRouter.');
  assert.match(claudeModelProblem({ label: 'Opus', provider: 'claude-subscription', name: 'claude-opus-5-5' }), /Haiku 5\.5/);
  assert.match(claudeModelProblem({ label: 'Sonnet', provider: 'openrouter', name: 'anthropic/claude-sonnet-5.5' }), /Haiku 5\.5/);
  assert.equal(claudeModelProblem({ label: 'Luna', provider: 'codex', name: 'gpt-6-luna' }), undefined);
  assert.deepEqual([...referencedGlobals([{ ApiKey: '${global:or_key}', baseUrl: 'https://openrouter.ai/api/v1' }, { ApiKey: 'encrypted:abc' }])], ['or_key']);
});

test('seeding takes a key the operating system keeps, refuses a password, and copies only named global variables', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'harness-eval-seed-'));
  try {
    const source = path.join(root, 'source');
    const db = path.join(source, 'workspaces', 'default-workspace', 'db');
    await mkdir(db, { recursive: true });
    await mkdir(path.join(source, 'keys'));
    await writeFile(path.join(source, 'keys', 'system-key.json'), '{"store":"windows"}');
    await writeFile(path.join(db, 'models.json'), JSON.stringify([{ id: 'or', provider: 'openrouter', ApiKey: '${global:or_key}' }]));
    await writeFile(path.join(db, 'global_env_vars.json'), JSON.stringify({ or_key: { value: 'encrypted:a' }, other: { value: 'encrypted:b' } }));
    const seed = async (encryption, data) => {
      await writeFile(path.join(db, 'encryption_key.json'), JSON.stringify(encryption));
      return seedCredentials(source, new Map([['openrouter', 'or']]), path.join(root, data));
    };

    await seed({ encryption_type: 'user', key_protection: 'os-store' }, 'kept');
    const copied = path.join(root, 'kept', 'workspaces', 'default-workspace', 'db');
    assert.equal(await readFile(path.join(root, 'kept', 'keys', 'system-key.json'), 'utf8'), '{"store":"windows"}');
    assert.deepEqual(JSON.parse(await readFile(path.join(copied, 'global_env_vars.json'), 'utf8')), { or_key: { value: 'encrypted:a' } });
    assert.equal(JSON.parse(await readFile(path.join(copied, 'models.json'), 'utf8'))[0].ApiKey, '${global:or_key}');

    await assert.rejects(seed({ encryption_type: 'user' }, 'password'), /without a password/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a throwaway FLUJO never signs in with this computer\'s Codex or Claude login', () => {
  assert.match(hostLoginProblem({ provider: 'codex', name: 'gpt-6-luna' }, {}), /rotates the owner's token/);
  assert.match(hostLoginProblem({ provider: 'claude-subscription' }, { 'claude-subscription': { ApiKey: '' } }), /no stored token/);
  assert.equal(hostLoginProblem({ provider: 'claude-subscription' }, { 'claude-subscription': { ApiKey: '${global:claude_stx}' } }), undefined);
  assert.equal(hostLoginProblem({ provider: 'openrouter' }, {}), undefined);
});

test('a clone takes only the seeded entry\'s connection, never its model\'s own settings', () => {
  const seeded = { openrouter: { id: 'or', provider: 'openrouter', adapter: 'openrouter-agent', ApiKey: '${global:or_key}', baseUrl: 'https://openrouter.ai/api/v1',
    name: 'anthropic/claude-haiku-5.5', temperature: '0.0', reasoningEffort: 'max', maxTokens: 128000, contextWindow: 100000, supportedParameters: ['reasoning'] } };
  const clone = modelEntry({ label: 'Qwen', provider: 'openrouter', name: 'qwen/qwen3-30b-a3b-instruct-2507' }, 'eval-1', seeded);
  assert.deepEqual(clone, { provider: 'openrouter', adapter: 'openrouter-agent', ApiKey: '${global:or_key}', baseUrl: 'https://openrouter.ai/api/v1',
    id: 'eval-1', name: 'qwen/qwen3-30b-a3b-instruct-2507', displayName: 'Qwen', supportsTools: true });
  assert.equal(modelEntry({ label: 'Haiku', provider: 'openrouter', name: 'anthropic/claude-haiku-5.5', reasoningEffort: 'low' }, 'eval-2', seeded).reasoningEffort, 'low');
  assert.equal(modelEntry({ label: 'Luna', provider: 'codex', name: 'gpt-6-luna' }, 'eval-3', seeded), undefined);
});
