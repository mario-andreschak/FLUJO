import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';
import { createUltrateamRecord, mutateUltrateam } from '@/backend/services/ultrateam/teamStore';
import type { UltrateamRecord } from '@/backend/services/ultrateam/teamStore';

it('tells the chat of a team when the team is another one, and stays quiet when nothing changed', async () => {
  const heard: string[] = [];
  const forget = executionEventBus.subscribe('chat-with-team', event => {
    if (event.type === 'team:update') heard.push(event.teamId);
  });
  const announce = jest.spyOn(executionEventBus, 'announce');
  const heardAfter = async (change: Promise<unknown>) => {
    await change;
    await Promise.all(announce.mock.results.map(({ value }) => value));
    return heard;
  };
  const record = {
    teamId: 'team-that-tells', conversationId: 'chat-with-team', goal: 'Write a guide', status: 'working',
    createdAt: 1, updatedAt: 1, members: [],
  } as UltrateamRecord;
  expect(await heardAfter(createUltrateamRecord(record))).toEqual(['team-that-tells']);
  expect(await heardAfter(mutateUltrateam(record.teamId, current => ({ ...current, status: 'paused' })))).toHaveLength(2);
  expect(await heardAfter(mutateUltrateam(record.teamId, () => undefined))).toHaveLength(2);
  forget();
});
