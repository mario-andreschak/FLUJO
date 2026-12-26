/** @jest-environment node */
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { FactoryTeam } from 'flujo-factory/team';
import type { UltrateamRecord } from '@/backend/services/ultrateam/teamStore';
import type { UltrateamViewMessage } from '@/shared/types/ultrateam';

jest.mock('@/backend/execution/flow/helperAgents/startHelper', () => ({ startHelper: jest.fn(() => new Promise(() => undefined)) }));
jest.mock('@/backend/services/ultrateam/chatDelivery', () => ({ deliverTeamMessageToChat: async () => undefined, flushTeamOutbox: async () => undefined }));

import { ensureUltrateamRunning, recentUltrateamEvents, stopUltrateam, ultrateamFleetSummary } from '@/backend/services/ultrateam/teamRunner';
import { pageUltrateamEvents } from '@/backend/services/ultrateam/teamEvents';
import { createUltrateamRecord, ultrateamBoardPath, ultrateamDirectory } from '@/backend/services/ultrateam/teamStore';
import { executeUltrateamTool } from '@/backend/services/ultrateam/teamTools';
import { latestTeamMessages, viewUltrateam } from '@/backend/services/ultrateam/teamView';
import { waitUntil } from '../helpers/waitFor';

/** Looking at a team, on FACTORY's real board: however much was said in it, and while the board is slow to answer (#1972). */
describe('a look at a team that said a lot', () => {
  const SAID = 1200;
  const member = (name: string, role: 'lead' | 'builder' | 'reviewer') => ({ name, role, childConversationId: `c-${name}`, turns: 1, occupantTurns: 1 });

  async function teamThatSaidALot(teamId: string, status: UltrateamRecord['status']): Promise<UltrateamRecord> {
    await mkdir(ultrateamDirectory(teamId), { recursive: true });
    const team = new FactoryTeam(ultrateamBoardPath(teamId), { cwd: path.join(ultrateamDirectory(teamId), 'work') });
    team.create({ mission: 'A guide', agents: [{ id: 'boss', role: 'coordinator' }, { id: 'ana', parentId: 'boss' }, { id: 'rita', role: 'verifier', parentId: 'boss' }] });
    await team.supervisor().call('factory_assign', { taskId: 'goal', assignee: 'boss', problem: 'A guide', acceptance: 'Done.', verificationPolicy: { mode: 'review-only', reason: 'The reviewer judges it.' } });
    team.close();
    const board = new DatabaseSync(ultrateamBoardPath(teamId));
    board.exec('BEGIN');
    const message = board.prepare("INSERT INTO messages VALUES('ana',?,'boss',NULL,NULL,?,'digest',?)");
    const event = board.prepare("INSERT INTO events(type,subject,details,observed) VALUES('message_recorded',?,?,?)");
    const start = Date.now();
    for (let n = 1; n <= SAID; n += 1) {
      message.run(`m${n}`, JSON.stringify({ text: `Message ${n}`, audience: 'direct' }), start + n);
      event.run(`m${n}`, JSON.stringify({ sender: 'ana', recipient: 'boss' }), start + n);
    }
    board.exec('COMMIT');
    board.close();
    const record: UltrateamRecord = {
      teamId, conversationId: `chat-${teamId}`, goal: 'A guide', status, createdAt: 1, updatedAt: 1, members: [member('boss', 'lead'), member('ana', 'builder'), member('rita', 'reviewer')],
    };
    await createUltrateamRecord(record);
    return record;
  }

  const lastFifty = Array.from({ length: 50 }, (_, n) => `Message ${SAID - 49 + n}`);
  const textsOf = (messages: Array<{ text: string }>) => messages.map((message) => message.text);

  it('shows the last messages of a finished one, on its page, in the chat and page by page', async () => {
    const record = await teamThatSaidALot('team-finished', 'finished');
    const view = await viewUltrateam(record);
    expect(textsOf(await latestTeamMessages(record.teamId))).toEqual(lastFifty);
    expect(view.members.map(({ name, state, unread }) => [name, state, unread])).toEqual([['boss', 'done', SAID], ['ana', 'done', 0], ['rita', 'done', 0]]);
    expect(view.tasks.map((task) => task.taskId)).toEqual(['goal']);

    const status = await executeUltrateamTool('team_status', {}, record.conversationId);
    expect(textsOf((status as { data: { messages: UltrateamViewMessage[] } }).data.messages)).toEqual(lastFifty);

    const seen: string[] = [];
    for (let after: string | undefined, more = true; more;) {
      const page = await pageUltrateamEvents(record.teamId, { after, limit: 1000 });
      seen.push(...page.events.flatMap((event) => (event.topic === 'message' && event.type === 'message_sent' ? [event.text] : [])));
      ({ cursor: after, more } = page);
    }
    expect(seen).toEqual(Array.from({ length: SAID }, (_, n) => `Message ${n + 1}`));
  });

  it('shows the last messages of one that is picked up in the middle, and what is said from then on', async () => {
    const record = await teamThatSaidALot('team-at-work', 'working');
    await ensureUltrateamRunning(record);
    const before = await recentUltrateamEvents(record.teamId);
    expect(before.filter((event) => event.type === 'message_sent').at(-1)).toMatchObject({ text: `Message ${SAID}` });
    const said = async () => textsOf(await latestTeamMessages(record.teamId));
    expect(await said()).toEqual(lastFifty);

    const team = new FactoryTeam(ultrateamBoardPath(record.teamId));
    await team.member('ana').call('factory_message', { recipient: 'boss', text: 'One more' });
    await waitUntil(async () => (await said()).at(-1) === 'One more', { waitingFor: 'the new message' });
    await stopUltrateam(record.teamId);
  });

  it('leaves everything else going on while the board is held up', async () => {
    const record = await teamThatSaidALot('team-held-up', 'finished');
    const holder = new DatabaseSync(ultrateamBoardPath(record.teamId));
    holder.exec('PRAGMA locking_mode=EXCLUSIVE; PRAGMA journal_mode=DELETE; BEGIN EXCLUSIVE');
    let beats = 0;
    let longest = 0;
    let last = performance.now();
    const beat = setInterval(() => { beats += 1; const now = performance.now(); longest = Math.max(longest, now - last); last = now; }, 10);
    const summary = ultrateamFleetSummary(record);
    await waitUntil(() => beats >= 150, { waitingFor: 'everything else to go on for a while' });
    clearInterval(beat);
    holder.close();
    expect((await summary).members.map((one) => one.state)).toEqual(['done', 'done', 'done']);
    expect(longest).toBeLessThan(1_000);
  });
});
