/** @jest-environment node */
import type { UltrateamRecord } from '@/backend/services/ultrateam/teamStore';
import { newChatFolder, removeChatFolder, saveChat, startServer } from '../helpers/chatServer';

jest.mock('@/backend/services/flow/flowDeletion', () => ({ findFlowUsage: async (flowId: string) => ({ flowId, flowName: flowId, uses: [], copySources: [] }) }));

beforeEach(newChatFolder);
afterEach(removeChatFolder);

it('names the AI teams at work in chats with the agent, not ended ones and not those of other agents', async () => {
  const server = startServer();
  await saveChat(server, 'mine', { flowId: 'writer' });
  await saveChat(server, 'other', { flowId: 'painter' });
  const { createUltrateamRecord } = jest.requireActual<typeof import('@/backend/services/ultrateam/teamStore')>('@/backend/services/ultrateam/teamStore');
  const team = (teamId: string, conversationId: string, more: Partial<UltrateamRecord> = {}) =>
    createUltrateamRecord({ teamId, conversationId, goal: `Goal of ${teamId}`, status: 'working', members: [], createdAt: 1, updatedAt: 1, ...more });
  await team('works', 'mine');
  await team('rests', 'mine', { status: 'paused', title: 'Website' });
  await team('ended', 'mine', { status: 'finished', outbox: [{ id: 'm', senderName: 'Lead', text: 'Done' } as never] });
  await team('elsewhere', 'other');
  const { agentUse } = jest.requireActual<typeof import('@/backend/services/flow/agentList')>('@/backend/services/flow/agentList');
  const { teams } = (await agentUse('writer', true))!;
  expect(teams).toHaveLength(2);
  expect(teams).toEqual(expect.arrayContaining([
    { teamId: 'works', name: 'Goal of works', conversationId: 'mine' },
    { teamId: 'rests', name: 'Website', conversationId: 'mine' },
  ]));
});
