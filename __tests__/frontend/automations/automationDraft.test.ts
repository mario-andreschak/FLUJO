import { copyOf, draftOf, inputOf, missingIn, missingInStart, newStart, patchOf, START_TYPES, suggestedName } from '@/frontend/components/automations/form/automationDraft';
import { cronOf, rhythmOf } from '@/utils/shared/cron';
import { automation } from './automations';

const named = (prompt: string) => suggestedName({ ...draftOf(), prompt }, 'Research assistant');

it('takes the name from the message, or from the agent', () => {
  expect(named('Read my new mail. Then tell me what is urgent.')).toBe('Read my new mail');
  expect(named('  First line\nSecond line')).toBe('First line');
  expect(named('')).toBe('Research assistant');
  const long = named('word '.repeat(40));
  expect(long).toMatch(/word…$/);
  expect(long.length).toBeLessThanOrEqual(61);
});

it('waits in line by default and starts nothing else', () => {
  expect(draftOf()).toMatchObject({ overlapStrategy: 'queue', startRestriction: 'unrestricted', emergency: false, superExclusive: false, condition: null });
});

it('keeps every rule of an automation, also in the words of older versions', () => {
  expect(draftOf(automation('a', { startRestriction: 'singleton', overlapStrategy: 'parallel' }))).toMatchObject({ startRestriction: 'unrestricted', overlapStrategy: 'queue' });
  expect(draftOf(automation('a', { startRestriction: 'exclusive', overlapStrategy: 'skip', emergency: true }))).toMatchObject({ startRestriction: 'exclusive', overlapStrategy: 'skip', emergency: true });
});

it('gives a copy its own secret address', () => {
  const source = automation('a', { trigger: { type: 'webhook', token: 'secret-of-a' } });
  const copy = copyOf(source, 'Copy of a');
  expect(copy).toMatchObject({ name: 'Copy of a', flowId: 'research' });
  expect(copy.trigger).toMatchObject({ type: 'webhook', token: expect.not.stringMatching('secret-of-a') });
});

it('says what a change takes away', () => {
  const draft = draftOf(automation('a', { personaId: 'jim', behaviorSlotKey: 'mail' }));
  expect(patchOf(draft, 'a')).toMatchObject({ personaId: 'jim', behaviorSlotKey: 'mail' });
  expect(patchOf({ ...draft, personaId: undefined }, 'a')).toMatchObject({ personaId: null, behaviorSlotKey: null, aiGate: null });
  expect(inputOf(draftOf(), 'a')).not.toHaveProperty('personaId');
});

it('knows the first thing that is missing in each start', () => {
  expect(START_TYPES.map(type => missingInStart(newStart(type)))).toEqual([undefined, 'folder', 'app', 'app', 'website', 'otherAgent', undefined]);
  expect(missingInStart({ type: 'url-watch', url: 'javascript:alert(1)', cron: '* * * * *' })).toBe('website');
  expect(missingInStart({ type: 'flow-event', source: { topic: ' ' } })).toBe('signal');
  expect(missingInStart({ type: 'flow-event', source: { flowId: 'x' }, on: [] })).toBe('ends');
  expect(missingIn(draftOf())).toBe('agent');
  const ready = draftOf(automation('a'));
  expect(missingIn(ready)).toBeUndefined();
  expect(missingIn({ ...ready, condition: { mode: 'llm-gate', condition: '', modelId: 'm' } })).toBe('condition');
  expect(missingIn({ ...ready, condition: { mode: 'llm-gate', condition: 'It is about money', modelId: '' } })).toBe('checker');
});

it.each(['30 7 * * *', '0 9 * * 1-5', '0 9 * * 0', '15 6 31 * *', '*/15 * * * *', '0 */6 * * *', '*/30 * * * * *'])('reads %s as a rhythm and writes the same pattern', pattern => {
  expect(cronOf(rhythmOf(pattern)!)).toBe(pattern);
});

it.each(['0 9 * * 1,3', '0 9 1 1 *', '5 0 * * * *', '@daily', '', '0 9-17 * * *'])('leaves %s as a pattern of its own', pattern => {
  expect(rhythmOf(pattern)).toBeUndefined();
});
