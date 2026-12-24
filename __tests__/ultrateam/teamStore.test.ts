import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';
import { createUltrateamRecord, mutateUltrateam } from '@/backend/services/ultrateam/teamStore';
import type { UltrateamRecord } from '@/backend/services/ultrateam/teamStore';

it('tells the chat of a team when the team is another one, and stays quiet when nothing changed', async () => {
  const heard: string[] = [];
  const forget = executionEventBus.subscribe('chat-with-team', event => {
    if (event.type === 'team:update') heard.push(event.teamId);
  });
  const record = {
    teamId: 'team-that-tells', conversationId: 'chat-with-team', goal: 'Write a guide', status: 'working',
    createdAt: 1, updatedAt: 1, members: [],
  } as UltrateamRecord;
  await createUltrateamRecord(record);
  expect(heard).toEqual(['team-that-tells']);
  await mutateUltrateam(record.teamId, current => ({ ...current, status: 'paused' }));
  expect(heard).toHaveLength(2);
  await mutateUltrateam(record.teamId, () => undefined);
  expect(heard).toHaveLength(2);
  forget();
});
