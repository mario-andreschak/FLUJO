/**
 * Helpers from a prompt (#1706): the parent's apps only narrow, the parent's
 * AI is the default, and answers are checked against the caller's schema.
 */
import type { Flow } from '@/shared/types/flow';
import type { Model } from '@/shared/types/model';
import { compileFlowSpec } from '@/utils/shared/flowSpecCompiler';
import { buildHelperFlow, findParentStep, helperFlowId, isHelperFlowId, narrowApps, resolveHelperModel } from '@/backend/execution/flow/helperAgents/helperFlow';
import { checkAgainstSchema, extractJson, schemaRetryPrompt } from '@/backend/execution/flow/helperAgents/helperAnswer';

const models = [
  { id: 'm1', name: 'gpt', displayName: 'GPT' },
  { id: 'm2', name: 'claude', displayName: 'Claude' },
] as Model[];

function parentFlow(): Flow {
  return compileFlowSpec({
    name: 'Parent',
    nodes: [
      { key: 'start', type: 'start' },
      { key: 'chat', type: 'process', model: 'm1', servers: [{ name: 'files', tools: ['read', 'write'] }, { name: 'github' }] },
      { key: 'finish', type: 'finish' },
    ],
    edges: [{ from: 'start', to: 'chat' }, { from: 'chat', to: 'finish' }],
  }, { models, servers: [{ name: 'files' }, { name: 'github' }], serverTools: { files: ['read', 'write', 'delete'], github: ['search'] } }).flow!;
}

describe('the parent step', () => {
  it('is the preferred step, the current one, or the first Process step', () => {
    const flow = parentFlow();
    const processId = flow.nodes.find((node) => node.type === 'process')!.id;
    const step = findParentStep(flow, [undefined, 'missing'])!;
    expect(step.nodeId).toBe(processId);
    expect(findParentStep(flow, ['missing', processId])!.nodeId).toBe(processId);
    expect(step.model).toBe('m1');
    expect(step.servers.map((server) => server.name).sort()).toEqual(['files', 'github']);
    expect(findParentStep(undefined, [])).toBeUndefined();
  });
});

describe('apps only narrow', () => {
  const parent = [{ name: 'files', tools: ['read', 'write'] }, { name: 'github' }];

  it('defaults to the parent step\'s apps', () => {
    expect(narrowApps(parent, undefined)).toEqual({ ok: true, servers: parent });
  });

  it('allows fewer apps and fewer tools', () => {
    expect(narrowApps(parent, [{ server: 'files', tools: ['read'] }])).toEqual({ ok: true, servers: [{ name: 'files', tools: ['read'] }] });
    expect(narrowApps(parent, [{ server: 'github', tools: ['search'] }])).toEqual({ ok: true, servers: [{ name: 'github', tools: ['search'] }] });
    expect(narrowApps(parent, [])).toEqual({ ok: true, servers: [] });
  });

  it('refuses an app or a tool the parent step does not have', () => {
    expect(narrowApps(parent, [{ server: 'mail' }])).toMatchObject({ ok: false, error: expect.stringContaining('"mail"') });
    expect(narrowApps(parent, [{ server: 'files', tools: ['delete'] }])).toMatchObject({ ok: false, error: expect.stringContaining('"delete"') });
  });
});

describe('the helper flow', () => {
  it('resolves the AI by id, display name or name', () => {
    expect(resolveHelperModel('m2', models)?.id).toBe('m2');
    expect(resolveHelperModel('claude', models)?.id).toBe('m2');
    expect(resolveHelperModel('GPT', models)?.id).toBe('m1');
    expect(resolveHelperModel('nope', models)).toBeUndefined();
  });

  it('is a one-step agent with a namespaced id, its apps, checklist and tool sets', () => {
    const built = buildHelperFlow({
      childConversationId: 'child-1', label: 'Researcher', model: models[1], servers: [{ name: 'files', tools: ['read'] }],
      serverTools: { files: ['read'] }, knownServers: ['files'], models, enableTodoTool: true, toolSets: ['team:alice', 'team:alice'],
      outputSchema: { type: 'object', properties: { score: { type: 'number' } }, required: ['score'] },
    });
    if ('error' in built) throw new Error(built.error);
    expect(built.flow.id).toBe(helperFlowId('child-1'));
    expect(isHelperFlowId(built.flow.id)).toBe(true);
    expect(built.flow.name).toBe('Researcher');
    const step = built.flow.nodes.find((node) => node.type === 'process')!;
    expect(step.data.properties).toMatchObject({ boundModel: 'm2', enableTodoTool: true, toolSets: ['team:alice'] });
    expect(String(step.data.properties?.promptTemplate)).toContain('"required":["score"]');
    const mcp = built.flow.nodes.filter((node) => node.type === 'mcp');
    expect(mcp.map((node) => node.data.properties?.enabledTools)).toEqual([['read']]);
  });
});

describe('schema answers', () => {
  const schema = { type: 'object', properties: { verdict: { type: 'string', enum: ['yes', 'no'] }, score: { type: 'number' } }, required: ['verdict'] };

  it('finds JSON in a plain answer, a fenced block or around prose', () => {
    expect(extractJson('{"a":1}')).toEqual({ found: true, value: { a: 1 } });
    expect(extractJson('Here:\n```json\n{"a":2}\n```')).toEqual({ found: true, value: { a: 2 } });
    expect(extractJson('Sure! {"a":3} done')).toEqual({ found: true, value: { a: 3 } });
    expect(extractJson('no json here')).toEqual({ found: false });
  });

  it('accepts a matching answer and lists the reasons of a wrong one', () => {
    expect(checkAgainstSchema('{"verdict":"yes","score":3}', schema)).toEqual({ ok: true, json: { verdict: 'yes', score: 3 } });
    const wrong = checkAgainstSchema('{"verdict":"maybe"}', schema);
    expect(wrong.ok).toBe(false);
    if (!wrong.ok) expect(wrong.reasons.join(' ')).toContain('verdict');
    expect(checkAgainstSchema('{"score":1}', schema).ok).toBe(false);
    expect(checkAgainstSchema('plain words', schema)).toEqual({ ok: false, reasons: ['The answer is not JSON.'] });
  });

  it('asks again with the reasons and the schema', () => {
    const prompt = schemaRetryPrompt(['verdict: Required'], schema);
    expect(prompt).toContain('- verdict: Required');
    expect(prompt).toContain('"enum":["yes","no"]');
  });
});
