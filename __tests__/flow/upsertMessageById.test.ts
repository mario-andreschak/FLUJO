import { upsertMessageById, upsertMessagesById } from '@/backend/execution/flow/conversationMessages';
import { FlujoChatMessage } from '@/shared/types/chat';

const msg = (id: string, content: string): FlujoChatMessage =>
  ({ id, role: 'assistant', content, timestamp: 1 } as FlujoChatMessage);

describe('upsertMessageById', () => {
  it('appends a new message', () => {
    const messages = [msg('a', 'first')];
    upsertMessageById(messages, msg('b', 'second'));
    expect(messages.map(m => m.id)).toEqual(['a', 'b']);
  });

  it('replaces an existing message in place (idempotent by id)', () => {
    const messages = [msg('a', 'first'), msg('b', 'second')];
    // Same id, updated content (e.g. the end-of-run copy that gains usage).
    upsertMessageById(messages, msg('b', 'second-updated'));
    expect(messages).toHaveLength(2); // no duplicate
    expect(messages[1]).toMatchObject({ id: 'b', content: 'second-updated' });
  });

  it('is a no-op-shaped convergence when called twice with the same message', () => {
    const messages: FlujoChatMessage[] = [];
    const m = msg('x', 'once');
    upsertMessageById(messages, m);
    upsertMessageById(messages, m);
    expect(messages).toHaveLength(1);
  });
});

describe('upsertMessagesById', () => {
  it('puts many messages in as one by one would, and leaves the list it was given alone', () => {
    const messages = [msg('a', 'first'), msg('b', 'second')];
    const updates = [msg('c', 'third'), msg('a', 'first again'), msg('c', 'third again')];
    const oneByOne = [...messages];
    updates.forEach(update => upsertMessageById(oneByOne, update));

    expect(upsertMessagesById(messages, updates)).toEqual(oneByOne);
    expect(messages.map(message => message.content)).toEqual(['first', 'second']);
  });
});
