/** Receipts of messages between agents: nothing still on its way is ever forgotten (audit 86). */
const task: { messageReceipts?: Array<{ messageId: string; status: string }> } = {};
jest.mock('@/backend/services/subflowTasks', () => ({
  patchTask: jest.fn(async (_id: string, patch: (current: typeof task) => typeof task) => Object.assign(task, patch(task))),
}));

import { agentMessageReceipts, trackAgentMessage } from '@/backend/execution/flow/agentMessageReceipts';
import { clearSteeringInbox, enqueueSteeringMessage, markSteeringDelivered } from '@/backend/execution/flow/steeringInbox';

const settle = () => new Promise(resolve => setImmediate(resolve));

function send(from: string, to: string, messageId: string, taskIds?: string[]) {
  enqueueSteeringMessage(to, { id: messageId, role: 'user', content: 'Hello', timestamp: 1 });
  trackAgentMessage({ messageId, from, to, taskIds });
}

it('follows every message that is still on its way, however many there are', async () => {
  for (let index = 0; index < 200; index += 1) send('lead', `helper-${index}`, `message-${index}`);
  expect(agentMessageReceipts('lead', () => true).filter(receipt => receipt.status === 'queued')).toHaveLength(200);

  markSteeringDelivered('helper-0', ['message-0']);
  await settle();
  expect(agentMessageReceipts('lead', () => true).find(receipt => receipt.messageId === 'message-0')).toMatchObject({ status: 'delivered' });
  for (let index = 0; index < 200; index += 1) clearSteeringInbox(`helper-${index}`);
});

it('lists the last message to an agent once the earlier ones arrived', async () => {
  for (const id of ['first', 'second']) {
    send('writer', 'reader', id);
    markSteeringDelivered('reader', [id]);
    await settle();
  }
  expect(agentMessageReceipts('writer', () => true).map(receipt => receipt.messageId)).toEqual(['second']);
  clearSteeringInbox('reader');
});

it('keeps every receipt on the task of a helper', async () => {
  for (let index = 0; index < 60; index += 1) send('boss', 'child', `note-${index}`, ['task']);
  markSteeringDelivered('child', ['note-0']);
  await settle();
  expect(task.messageReceipts).toHaveLength(60);
  expect(task.messageReceipts!.find(receipt => receipt.messageId === 'note-0')).toMatchObject({ status: 'delivered' });
  clearSteeringInbox('child');
});
