/** An open window hears how its chat is set up without its messages being read, and only when something of it can be different. */
import { ENDURING_AGENT_COLLECTIONS } from '@/backend/services/enduringAgents/collections';
import { tellStoredChange } from '@/utils/storage/storedChanges';
import { nextTurn, waitUntil } from '../helpers/waitFor';

const read = jest.fn(async (_id: string) => ({ flowId: 'agent' }));
jest.mock('@/backend/execution/flow/loadConversationState', () => ({ loadConversationMetadataReadOnly: (id: string) => read(id) }));
jest.mock('@/backend/execution/flow/conversationLog', () => ({ warmConversationSequence: async () => undefined }));
jest.mock('@/backend/execution/flow/chatSetup/setupOfChat', () => ({ setupOfChat: async () => ({ apps: [] }) }));

import { watchSetup } from '@/backend/execution/flow/chatSetup/tellSetup';

it('looks again when an agent with memory changes, and not for what it does', async () => {
  const stop = watchSetup('chat');
  const looks = (count: number) => waitUntil(() => read.mock.calls.length === count, { waitingFor: `look number ${count}` });
  await looks(1);
  for (const collection of [ENDURING_AGENT_COLLECTIONS.leases, ENDURING_AGENT_COLLECTIONS.activities, ENDURING_AGENT_COLLECTIONS.mailboxItems]) {
    tellStoredChange(collection, 'one', {});
  }
  for (let turn = 0; turn < 5; turn += 1) await nextTurn();
  expect(read).toHaveBeenCalledTimes(1);
  tellStoredChange(ENDURING_AGENT_COLLECTIONS.personas, 'jim', {});
  await looks(2);
  tellStoredChange('flows', 'agent', {});
  await looks(3);
  stop();
});
