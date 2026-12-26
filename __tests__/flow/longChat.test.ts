/** A new message in a very long chat costs what the message needs, not a look at every earlier message (#2119). */
import { createRunPassGuard } from '@/backend/execution/flow/runPassGuard';
import { LoggedMessages } from '@/backend/execution/flow/shownMessages';
import { finalizeModelInputMaterialization, prepareModelInputMaterialization } from '@/backend/execution/flow/materializeModelInput';
import { freezeFinishedMessage } from '@/backend/execution/flow/conversationMessages';
import { sameAtStart } from '@/backend/execution/flow/grownChat';
import { stampWorkingFolder } from '@/backend/execution/flow/messageClock';
import type { SharedState } from '@/backend/execution/flow/types';
import type { FlujoChatMessage } from '@/shared/types/chat';

const message = (id: string, fields: Partial<FlujoChatMessage> = {}) =>
  ({ id, role: 'user', content: `text of ${id}`, timestamp: 1, ...fields }) as FlujoChatMessage;
const earlier = Array.from({ length: 3 }, (_, index) => message(`m${index}`));

it('learns in short turns where messages stand and then replaces, adds and removes them there', async () => {
  const logged = await new LoggedMessages('shown', earlier).learnPlaces();
  logged.put(message('m1', { content: 'changed' }));
  logged.put(message('new'));
  logged.remove('m0');
  expect(logged.list().map(({ id, content }) => [id, content])).toEqual([['m1', 'changed'], ['m2', 'text of m2'], ['new', 'text of new']]);
});

it('counts the messages that are still the very same', () => {
  expect(sameAtStart([...earlier, message('new')], earlier)).toBe(3);
  expect(sameAtStart([earlier[0], { ...earlier[1] }, earlier[2]], earlier)).toBe(1);
  expect(sameAtStart(earlier, [])).toBe(0);
});

it('writes the folder on the new message only and leaves the others as they are', () => {
  const messages = stampWorkingFolder([...earlier, message('new')], earlier, '/work');
  expect(sameAtStart(messages, earlier)).toBe(3);
  expect(messages[3].workingFolder).toBe('/work');
});

it('keeps the folder of an earlier message that comes again without it', () => {
  const told = [message('m0', { workingFolder: '/first' }), message('m1')];
  const messages = stampWorkingFolder([message('m0'), message('m1')], told, undefined);
  expect(messages.map(({ workingFolder }) => workingFolder)).toEqual(['/first', '']);
});

it('does not read the chat a run finds when it starts', () => {
  const read = jest.fn(() => 'text');
  const found = Object.defineProperty(message('m0'), 'content', { get: read }) as FlujoChatMessage;
  const state = { messages: [found] } as unknown as SharedState;
  const guard = createRunPassGuard(() => state);
  expect(guard.next()).toBe('continue');
  expect(read).not.toHaveBeenCalled();
});

it('gives the model finished messages as they are, and an unfinished one as it was', () => {
  const finished = freezeFinishedMessage(message('done'));
  const open = message('open');
  const base = prepareModelInputMaterialization({ canonicalMessages: [finished, open], systemMessage: message('system', { role: 'system' }) });
  const { wireMessages, folded } = finalizeModelInputMaterialization({ ...base, systemContent: null });
  Object.assign(open, { content: 'changed later' });
  expect(folded.find(({ id }) => id === 'done')).toBe(finished);
  expect(wireMessages.find(({ id }) => id === 'open')?.content).toBe('text of open');
});
