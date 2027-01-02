import { translate } from '@/frontend/i18n/messages';
import { stepMarks } from '@/frontend/components/Agents/steps/stepMarks';
import { hasItsHelpers, jobsOf, withJobs, type Jobs, type StepValues } from '@/frontend/components/Agents/steps/stepValues';
import { validateFlow } from '@/utils/shared/flowValidation';
import { simpleAgent, step } from './testAgent';
import type { FlowNode } from '@/shared/types/flow';

const words: Parameters<typeof stepMarks>[1] = { t: (key, values) => translate('en', key, values), formatNumber: String };
const marks = (node: FlowNode) => stepMarks(node.data, words).map(({ text, then, says }) => then ? `${text} > ${then}` : text ?? says);
const after = (values: StepValues, change: StepValues) => Object.fromEntries(Object.entries({ ...values, ...change }).filter(([, value]) => value !== undefined));

describe('the jobs of a helper', () => {
  const AGENTS = [{ id: 'a' }, { id: 'b' }];

  it.each<[Jobs, StepValues]>([
    ['one', { subflowId: 'a' }],
    ['one', { subflowId: 'a', parallelSubflowIds: [], spawnBriefs: [] }],
    ['list', { subflowId: 'a', spawnBriefs: ['Read it', 'Check it'] }],
    ['each', { subflowId: 'a', mapOverList: true }],
    ['several', { parallelSubflowIds: ['a', 'b'] }],
    ['several', { parallelSubflowIdsVar: 'team' }],
  ])('are %s for %j', (jobs, values) => expect(jobsOf(values)).toBe(jobs));

  it('keeps the agent and leaves nothing that contradicts the choice, whichever was chosen before', () => {
    const all: Jobs[] = ['one', 'list', 'each', 'several'];
    for (const first of all) {
      for (const second of all) {
        const before = after({ subflowId: 'a' }, withJobs({ subflowId: 'a' }, first));
        const now = after(before, withJobs(before, second));
        expect(jobsOf(now)).toBe(second);
        expect(second === 'several' ? now.parallelSubflowIds : now.subflowId).toEqual(second === 'several' ? ['a'] : 'a');
        const helper = step('help', 'subflow', now);
        expect(hasItsHelpers(helper, AGENTS)).toBe(true);
        expect(validateFlow(simpleAgent(helper)).issues.filter(({ code }) => /^subflow-/.test(code))).toEqual([]);
      }
    }
  });

  it('asks for an agent while none helps', () => {
    expect(hasItsHelpers(step('help', 'subflow', {}), AGENTS)).toBe(false);
    expect(hasItsHelpers(step('help', 'subflow', { parallelSubflowIds: ['a', 'gone'] }), AGENTS)).toBe(false);
    expect(hasItsHelpers(step('help', 'subflow', { parallelSubflowIds: ['a', 'b'] }), AGENTS)).toBe(true);
  });
});

describe('what the map says was chosen for a step', () => {
  it('shows what an AI gets and passes on, also when nobody chose it', () => {
    expect(marks(step('write', 'process'))).toEqual(['Whole chat > Everything']);
    expect(marks(step('write', 'process', { inputMode: 'latest-message', outputMode: 'latest-message', requireApprovalForWrites: true, captureVariable: 'draft' })))
      .toEqual(['Last message > Only its answer', 'Ask me before it changes something', 'draft']);
  });

  it('shows how many jobs helpers get and whether they work side by side', () => {
    expect(marks(step('help', 'subflow', { subflowId: 'a' }))).toEqual(['Whole chat > Everything']);
    expect(marks(step('help', 'subflow', { subflowId: 'a', spawnBriefs: ['One', 'Two', ' '] }))).toEqual(['Whole chat > Everything', 'Jobs: 2', 'At once: up to 4']);
    expect(marks(step('help', 'subflow', { parallelSubflowIds: ['a', 'b', 'c'], concurrencyLimit: 1, inputMode: 'isolated', outputMode: 'final-only' })))
      .toEqual(['Only the task > Only its answer', 'Agents: 3', 'One after the other']);
  });

  it('shows what a person does and what a fixed step holds', () => {
    expect(marks(step('ask', 'human', { mode: 'edit' }))).toEqual(['Review and edit']);
    expect(marks(step('fixed', 'static', { entries: [{ kind: 'message' }, { kind: 'message' }, { kind: 'toolCall' }] }))).toEqual(['Text: 2', 'Tool: 1']);
    expect(marks(step('end', 'finish'))).toEqual([]);
  });
});
