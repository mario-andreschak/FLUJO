import { readFileSync } from 'node:fs';
import path from 'node:path';
import { hasPlainWords } from '@/frontend/i18n/flowValidation';
import { repairOf } from '@/frontend/components/Agents/page/repairs';
import { answersOf } from '@/frontend/components/Agents/steps/stepTree';
import { setAfterAnswer } from '@/frontend/components/Agents/steps/wayEdits';
import { validateFlow } from '@/utils/shared/flowValidation';
import type { Flow } from '@/shared/types/flow';
import { simpleAgent, step } from './testAgent';

const SOURCES = ['flowValidation', 'humanStep', 'modelDecision', 'decisionRules'];

it('says every finding in the words of the person', () => {
  const code = SOURCES.map(name => readFileSync(path.join(process.cwd(), 'src/utils/shared', `${name}.ts`), 'utf8')).join('\n');
  const found = [...code.matchAll(/(?:add\(\s*(?:[^,()]*,\s*)?|code: )'([a-z]+(?:-[a-z]+)+)'/g)].map(([, name]) => name);
  expect(found.length).toBeGreaterThan(60);
  expect([...new Set(found)].filter(name => !hasPlainWords(name))).toEqual([]);
});

describe('The buttons of "Check it"', () => {
  const agent = simpleAgent(step('draft'), step('ask', 'human', { mode: 'approval', prompt: 'Send it?' }), step('send'));
  const problemsOf = (current: Flow) => validateFlow(current, {}).issues.map(({ code }) => code);
  const repaired = (current: Flow, code: string) => {
    const issue = validateFlow(current, {}).issues.find(found => found.code === code)!;
    return repairOf(issue)!.repair(current, issue.nodeId!);
  };

  it('repair a line both ways, a no that goes on like a yes, and a step nothing leads to', () => {
    const both = { ...agent, edges: agent.edges.map(edge => edge.id === 'draft>ask' ? { ...edge, data: { ...edge.data, bidirectional: true } } : edge) };
    expect(problemsOf(repaired(both, 'human-line-both-ways'))).not.toEqual(expect.arrayContaining(['human-line-both-ways', 'unreachable-node']));

    const same = setAfterAnswer(agent, 'ask', 'rejected', 'goOn');
    const stopping = repaired(same, 'human-continue-without-route');
    expect(answersOf(stopping, stopping.nodes[2]).map(({ to }) => to?.id)).toEqual(['send', undefined]);

    const lost = { ...agent, nodes: [...agent.nodes, step('lost')] };
    expect(repaired(lost, 'unreachable-node').nodes.map(({ id }) => id)).not.toContain('lost');
  });
});
