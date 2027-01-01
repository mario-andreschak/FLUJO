import omit from 'lodash/omit';
import { changesOf, copyOf, draftOf, inputOf, isOver, missingIn, missingInStart, newStart, patchOf, START_TYPES, suggestedName } from '@/frontend/components/automations/form/automationDraft';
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

it('knows that a single date is over, unless it was saved like that', () => {
  const at = (cron: string) => automation('a', { trigger: { type: 'schedule', cron, timezone: 'UTC' } });
  const now = new Date('2027-01-04T12:00:00Z');
  expect(isOver(draftOf(at('2027-01-04T11:59:00')), now)).toBe(true);
  expect(isOver(draftOf(at('2027-01-04T12:01:00')), now)).toBe(false);
  expect(isOver(draftOf(at('0 9 * * *')), now)).toBe(false);
  expect(isOver(draftOf(at('2027-01-04T11:59:00')), now, at('2027-01-04T11:59:00'))).toBe(false);
  expect(isOver(draftOf(at('2027-01-04T11:59:00')), now, at('2027-01-01T09:00:00'))).toBe(true);
});

it('gives a copy its own secret address', () => {
  const source = automation('a', { trigger: { type: 'webhook', token: 'secret-of-a' } });
  const copy = copyOf(source, 'Copy of a');
  expect(copy).toMatchObject({ name: 'Copy of a', flowId: 'research' });
  expect(copy.trigger).toMatchObject({ type: 'webhook', token: expect.not.stringMatching('secret-of-a') });
});

it('copies everything but the id, the name and the secrets, also what the form does not show', () => {
  const source = automation('a', {
    approvalPolicy: 'pause', folder: 'Office', enabled: false, favorite: true, prompt: 'Sort my mail.', saveConversations: true, overlapStrategy: 'skip',
    startRestriction: 'unrestricted', superExclusive: true, emergency: false, nonExclusiveBehavior: 'skip',
    aiGate: { mode: 'llm-gate', condition: 'It is urgent', modelId: 'm' }, trigger: { type: 'webhook', token: 'secret-of-a' },
    generationId: 'g', startedBy: 'someone',
  });
  const own = ['id', 'name', 'trigger', 'createdAt', 'updatedAt', 'generationId', 'startedBy'];
  const copy = inputOf(copyOf(source, 'Copy of a'), 'Copy of a', source);
  expect(omit(copy, own)).toEqual(omit(source, own));
  expect(Object.keys(copy)).not.toEqual(expect.arrayContaining(['id']));
  expect(copy).not.toHaveProperty('generationId');
  expect(copy).not.toHaveProperty('startedBy');
});

it('gives a copy the agent that was chosen for it', () => {
  const source = automation('a', { personaId: 'jim', behaviorSlotKey: 'mail' });
  expect(inputOf({ ...copyOf(source, 'b'), personaId: undefined, flowId: 'write' }, 'b', source)).not.toHaveProperty('personaId');
});

it('keeps when it asks, also for one that ends instead of asking', () => {
  expect(draftOf().approvalPolicy).toBe('auto');
  for (const approvalPolicy of ['matters', 'pause', 'fail'] as const) {
    const before = automation('a', { approvalPolicy });
    expect(changesOf(draftOf(before), 'a', before)).toEqual({});
    expect(changesOf({ ...draftOf(before), approvalPolicy: 'auto' }, 'a', before)).toEqual({ approvalPolicy: 'auto' });
  }
});

it('sends only what was changed', () => {
  const before = automation('a', { prompt: 'Old', overlapStrategy: 'skip' });
  expect(changesOf(draftOf(before), 'a', before)).toEqual({});
  expect(changesOf({ ...draftOf(before), prompt: 'New' }, 'a', before)).toEqual({ prompt: 'New' });
  expect(changesOf(draftOf(automation('a')), 'a', automation('a'))).toEqual({});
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

it.each(['30 7 * * *', '0 9 * * 1-5', '0 9 * * 0', '15 6 31 * *', '0 9 * * 1,3', '0 9 L * *', '0 9 * * 1#1', '30 18 * * 5#L', '0 9 24 12 *', '2027-01-04T15:00:00', '*/15 * * * *', '0 */6 * * *', '*/30 * * * * *'])('reads %s as a rhythm and writes the same pattern', pattern => {
  expect(cronOf(rhythmOf(pattern)!)).toBe(pattern);
});

it.each(['*/45 * * * *', '0 */5 * * *', '*/40 * * * * *', '0 9 * * 1#5', '0 9 1-7 1 *', '5 0 * * * *', '@daily', '', '0 9-17 * * *'])('leaves %s as a pattern of its own', pattern => {
  expect(rhythmOf(pattern)).toBeUndefined();
});
