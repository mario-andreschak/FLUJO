import { keptAnswers } from '@/frontend/components/Agents/steps/keptAnswers';
import { agentOf, step } from './testAgent';

it('finds what the other steps keep, whatever kind of step they are', () => {
  const agent = agentOf([
    step('write', 'process', { captureVariable: 'draft', captureKv: 'global/style' }),
    step('ask', 'human', {}),
    step('fixed', 'static', { entries: [{ kind: 'message', text: 'Hi' }, { kind: 'toolCall', captureVariable: 'files' }] }),
    step('last', 'process', { captureVariable: 'own' }),
  ], []);
  expect(keptAnswers(agent, 'last').map(({ step: { id }, ref: { kind, name } }) => [id, kind, name])).toEqual([
    ['write', 'var', 'draft'], ['write', 'kv', 'global/style'], ['ask', 'var', 'review.value'], ['fixed', 'var', 'files'],
  ]);
});
