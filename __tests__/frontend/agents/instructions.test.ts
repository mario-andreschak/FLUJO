import { instructionsOf, ownWaysOf, withInstructions, withWordsOfWay } from '@/frontend/components/Agents/steps/instructions';
import { setBothWays } from '@/frontend/components/Agents/map/mapEdits';
import { addStep, changeStep, detach, renameStep, addApp, appsOf } from '@/frontend/components/Agents/steps/stepEdits';
import { aboutStep } from '@/frontend/components/Agents/steps/stepWords';
import type { Flow } from '@/shared/types/flow';
import { formatList } from '@/frontend/i18n/core';
import { translate } from '@/frontend/i18n/messages';
import { agentOf, simpleAgent, step } from './testAgent';

const en = { t: (key: never) => translate('en', key), formatList: (values: Iterable<string>) => formatList('en', values) } as unknown as Parameters<typeof aboutStep>[2];
const promptOf = (agent: Flow, id: string) => agent.nodes.find(node => node.id === id)?.data.properties?.promptTemplate;
const wordsOf = (agent: Flow, id: string) => ownWaysOf(agent, agent.nodes.find(node => node.id === id)!).map(({ to, words }) => [to.id, words]);
const fieldOf = (agent: Flow, id: string) => instructionsOf(agent, agent.nodes.find(node => node.id === id)!);
const written = '  Read my mails.\n\nBe brief.\n';

const sorting = agentOf(
  [step('start', 'start'), step('sort', 'process', { promptTemplate: written }), step('answer', 'process', {}, 'Answer'), step('keep', 'process', {}, 'Keep'), step('end', 'finish')],
  ['start>sort', 'sort>answer', 'sort>keep', 'answer>end', 'keep>end'],
);

describe('What a person wrote for an AI', () => {
  it('stays letter by letter when steps come and go, while the AI is told where it can go', () => {
    const agent = addStep(simpleAgent(step('look', 'process', { promptTemplate: written })), step('write', 'process', {}, 'Write'));
    expect(fieldOf(agent, 'look')).toBe(written);
    expect(promptOf(agent, 'look')).toContain('hand off to ${tool:handoff__handoff_to_write}');
    expect(aboutStep(agent.nodes.find(({ id }) => id === 'look')!.data, new Map(), en)).toBe('Read my mails.');
  });

  it('does not get words nobody wrote when only an app comes or goes', () => {
    const agent = simpleAgent(step('look', 'process', { promptTemplate: written }));
    const withApp = addApp(agent, 'look', { server: 'web', name: 'Web', tools: ['search'] });
    expect(promptOf(withApp, 'look')).toBe(written);
    expect(promptOf(detach(withApp, 'look', appsOf(withApp, 'look')[0].id), 'look')).toBe(written);
  });

  it('is changed without touching when the AI goes where', () => {
    const agent = withWordsOfWay(sorting, 'sort', 'answer', 'If somebody asks a question');
    const changed = withInstructions(agent, 'sort', 'Sort them.');
    expect(fieldOf(changed, 'sort')).toBe('Sort them.');
    expect(promptOf(changed, 'sort')).toBe('Sort them.\n\nHandoff conditions:\n- If somebody asks a question, hand off to ${tool:handoff__handoff_to_answer}.');
  });

  it('keeps a hand-written line about a step that is not there', () => {
    const lost = 'Sort them.\n\nHandoff conditions:\n- If it is spam, hand off to ${tool:handoff__handoff_to_nobody}.\n- If it is a question, hand off to ${tool:handoff__handoff_to_answer}.';
    const agent = changeStep(sorting, 'sort', data => ({ ...data, properties: { promptTemplate: lost } }));
    expect(fieldOf(agent, 'sort')).toBe('Sort them.\n\n- If it is spam, hand off to ${tool:handoff__handoff_to_nobody}.');
    expect(wordsOf(agent, 'sort')).toEqual([['answer', 'If it is a question']]);
  });
});

describe('When an AI goes to which step', () => {
  it('is said in own words, letter by letter while somebody types, and no longer when they are emptied', () => {
    const typed = ['I', 'If ', 'If it'].reduce((agent, words) => {
      const next = withWordsOfWay(agent, 'sort', 'keep', words);
      expect(wordsOf(next, 'sort')).toEqual([['keep', words]]);
      return next;
    }, sorting);
    expect(promptOf(withWordsOfWay(typed, 'sort', 'keep', ' '), 'sort')).toBe(written);
  });

  it('follows the new name of the step it leads to, also into the text', () => {
    const agent = withInstructions(withWordsOfWay(sorting, 'sort', 'answer', 'If it is a question'), 'sort', 'Questions go to ${tool:handoff__handoff_to_answer}.');
    const renamed = changeStep(agent, 'answer', data => renameStep(data, 'Reply'));
    expect(fieldOf(renamed, 'sort')).toBe('Questions go to ${tool:handoff__handoff_to_reply}.');
    expect(wordsOf(renamed, 'sort')).toEqual([['answer', 'If it is a question']]);
  });

  it('keeps both words apart when two steps end up with the same name', () => {
    const agent = withWordsOfWay(withWordsOfWay(sorting, 'sort', 'answer', 'If it is a question'), 'sort', 'keep', 'If it is a bill');
    const renamed = changeStep(agent, 'answer', data => renameStep(data, 'Keep'));
    expect(new Map(wordsOf(renamed, 'sort') as [string, string][])).toEqual(new Map([['answer', 'If it is a question'], ['keep', 'If it is a bill']]));
  });

  it('is asked for the way back as soon as a connection goes both ways', () => {
    const agent = simpleAgent(step('look', 'process', { promptTemplate: 'Look.' }, 'Look'), step('write', 'process', { promptTemplate: 'Write.' }, 'Write'));
    const both = setBothWays(agent, 'look>write', true);
    expect(promptOf(both, 'write')).toContain('hand off to ${tool:handoff__handoff_to_look}');
    expect(promptOf(setBothWays(both, 'look>write', false), 'write')).not.toContain('handoff_to_look');
  });
});
