import { stepProblem, stepSummary, stepText } from '@/frontend/components/Agents/steps/stepSummary';
import { addApp } from '@/frontend/components/Agents/steps/stepEdits';
import { aboutStep, stepName } from '@/frontend/components/Agents/steps/stepWords';
import { ruleInWords } from '@/frontend/components/Agents/steps/wayWords';
import { formatList } from '@/frontend/i18n/core';
import { translate } from '@/frontend/i18n/messages';
import type { AgentRow } from '@/shared/types/agents';
import type { MCPServerConfig } from '@/shared/types/mcp';
import type { Model } from '@/shared/types/model';
import { simpleAgent, step } from './testAgent';

const en = { t: (key: never, values: never) => translate('en', key, values), formatList: (values: Iterable<string>) => formatList('en', values) } as unknown as Parameters<typeof aboutStep>[2];
const about = (...data: Parameters<typeof step>) => aboutStep(step(...data).data, new Map([['helper', 'Web researcher']]), en);

describe('What a step says about itself', () => {
  it('names steps nobody has named in the words of the person', () => {
    expect(stepName(step('a', 'process', {}, 'Process Node'), en.t, undefined)).toBe('AI');
    expect(stepName(step('a', 'start', {}, 'Start'), en.t, undefined)).toBe('For every step');
    expect(translate('de', 'agentEdit.kind.subflow')).toBe(stepName(step('a', 'subflow', {}, 'Subflow Node'), key => translate('de', key), undefined));
    expect(stepName(step('a', 'process', {}, 'Look it up'), en.t, undefined)).toBe('Look it up');
  });

  it('says in one line what a person wrote or chose', () => {
    expect(about('a', 'process', { promptTemplate: '\n  Look   it up.\nThen stop.' })).toBe('Look it up.');
    expect(about('a', 'human', { prompt: 'Is this right?' })).toBe('Is this right?');
    expect(about('a', 'signal', { topic: 'new-invoice' })).toBe('new-invoice');
    expect(about('a', 'subflow', { subflowId: 'helper' })).toBe('Web researcher');
    expect(about('a', 'mcp', { enabledTools: ['read', 'write'] })).toBe('read and write');
    expect(about('a', 'static', { entries: [{ kind: 'toolCall', toolName: 'read_file' }] })).toBe('read_file');
  });

  it('copes with a step from a package that is not what it should be', () => {
    expect(aboutStep({ label: 5, type: 'process', properties: { promptTemplate: 7 } } as never, new Map(), en)).toBe('');
    expect(aboutStep({ label: 'Tools', type: 'mcp', properties: { enabledTools: 'all' } } as never, new Map(), en)).toBe('All tools');
  });

  it('puts the AI and the apps of an AI step in one line, with the names the lists show', () => {
    const agent = addApp(simpleAgent(step('look', 'process', { boundModel: 'm1' })), 'look', { server: 'web', name: 'web', tools: [] });
    const known = { agent, models: [{ id: 'm1', name: 'opus', displayName: 'Claude Opus' } as Model], apps: [{ name: 'web', shownName: 'Web search' } as MCPServerConfig], agents: [] };
    expect(stepSummary(agent.nodes[1], known, en)).toBe('Claude Opus · Web search');
    expect(stepProblem(agent.nodes[1], known, en.t)).toBeUndefined();
    expect(stepText(agent.nodes.at(-1)!, known, en).name).toBe('Web search');
  });

  it('calls an app what the list of apps calls it today, and keeps a name a person typed', () => {
    const app = (name: string, more = {}) => step('app', 'mcp', { boundServer: 'github-studio-pc', ...more }, name);
    const named = (shownName: string) => [{ name: 'github-studio-pc', shownName }];
    for (const saved of ['github-studio-pc', 'MCP Node', 'GitHub · Studio PC']) {
      expect(stepName(app(saved), en.t, named('GitHub · Studio PC'))).toBe('GitHub · Studio PC');
      expect(stepName(app(saved), en.t, named('GitHub · Workshop'))).toBe('GitHub · Workshop');
    }
    expect(stepName(app('My code', { nameIsCustom: true }), en.t, named('GitHub · Workshop'))).toBe('My code');
    expect(stepName(app('GitHub · Studio PC'), en.t, [])).toBe('GitHub · Studio PC');
    expect(stepName(app('GitHub · Studio PC'), en.t, undefined)).toBe('GitHub · Studio PC');
  });

  it('says what is still missing, and nothing while it is not known yet', () => {
    const agent = addApp(simpleAgent(step('look', 'process', { boundModel: 'gone' }), step('ask', 'subflow', { subflowId: 'gone' })), 'look', { server: 'web', name: 'web', tools: [] });
    const [, look, ask] = agent.nodes;
    const problems = (known: object) => [look, ask].map(one => stepProblem(one, { agent, ...known }, en.t));
    expect(problems({})).toEqual([undefined, undefined]);
    expect(problems({ models: [], apps: [], agents: [] as AgentRow[] })).toEqual([en.t('agentEdit.model.needed'), en.t('agentEdit.helper.choose')]);
    expect(problems({ models: [{ id: 'gone' }], apps: [], agents: [{ id: 'gone' }] })).toEqual([en.t('agentEdit.apps.missingOne', { name: 'web' }), undefined]);
  });

  it('says the rule of a way in words', () => {
    expect(ruleInWords({ kind: 'contains', value: 'urgent' }, en.t)).toBe('contains “urgent”');
    expect(ruleInWords({ kind: 'exists', target: 'variable', variable: 'check.value', negate: true }, en.t)).toBe('not: check.value exists');
    expect(ruleInWords(undefined, en.t)).toBeUndefined();
  });
});
