import type { FactoryTeam } from 'flujo-factory/team';
import { sendBoardMessage } from '@/backend/services/ultrateam/boardMessage';

it('says how much of a long message arrived when the board refuses a later part', async () => {
  const text = `${'The start. '.repeat(3_000)}${'The end. '.repeat(3_000)}`;
  const arrived: string[] = [];
  const board = { call: async (_tool: string, message: { text: string }) => {
    if (arrived.length === 2) throw new Error('The board is paused.');
    arrived.push(message.text.replace(/^\(Part \d+ of \d+\)\n/, ''));
  } };
  const sent = sendBoardMessage({ supervisor: () => board } as unknown as FactoryTeam, { recipient: 'boss', text });
  const missing = await sent.then(() => '', (error: Error) => error.message);
  expect(missing).toContain('Only the first 2 of 4 parts arrived: The board is paused.');
  expect(missing).toContain(`“${text.slice(arrived.join('').length).slice(0, 80)}”`);
});
