/** @jest-environment node */
/** On FACTORY's real board: the lead of a team reads the pieces it puts together, however it names them. */
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { FactoryTeam } from 'flujo-factory/team';
import { callMemberBoardTool } from '@/backend/services/ultrateam/teamRunner';
import { ultrateamBoardPath, ultrateamDirectory } from '@/backend/services/ultrateam/teamStore';

const TEAM = 'team-pieces';
const reviewed = { mode: 'review-only', reason: 'The reviewer judges it.' };
let team: FactoryTeam;
const call = (name: string, tool: string, args: Record<string, unknown>) => callMemberBoardTool(TEAM, team.member(name), tool, args) as Promise<Record<string, never>>;

beforeAll(async () => {
  await mkdir(ultrateamDirectory(TEAM), { recursive: true });
  team = new FactoryTeam(ultrateamBoardPath(TEAM), { cwd: path.join(ultrateamDirectory(TEAM), 'work') });
  team.create({ mission: 'A poem', agents: [{ id: 'boss', role: 'coordinator' }, { id: 'ana', parentId: 'boss' }, { id: 'rita', role: 'verifier', parentId: 'boss' }] });
  await team.supervisor().call('factory_assign', { taskId: 'goal', assignee: 'boss', problem: 'A poem', acceptance: 'Done.', verificationPolicy: reviewed });
  await call('boss', 'factory_workflow', { action: 'claim', taskId: 'goal' });
  await call('boss', 'factory_assign', { taskId: 'plums', assignee: 'ana', parentTask: 'goal', problem: 'Four lines', acceptance: 'Four lines.', verificationPolicy: reviewed });
  await call('ana', 'factory_workflow', { action: 'claim', taskId: 'plums' });
  await call('ana', 'factory_submit_workspace', { taskId: 'plums', submissionId: 'plum-poem-1', summary: 'The poem', files: [{ path: 'plum.txt', content: 'Plum skin blushes' }] });
});
afterAll(() => team.close());

const checksum = async () => (await call('ana', 'factory_workflow', { action: 'get', taskId: 'plums' }) as unknown as { candidate: { manifestRef: string } }).candidate.manifestRef;

it.each([
  ['its id', async () => ({ candidateId: 'plum-poem-1' })],
  ['its task', async () => ({ taskId: 'plums' })],
  ['its task as the id', async () => ({ candidateId: 'plums' })],
  ['the checksum the board shows', async () => ({ candidateId: await checksum() })],
  ['that checksum without its kind', async () => ({ candidateId: (await checksum()).replace('sha256:', '') })],
])('finds a piece by %s', async (_name, named) => {
  expect(await call('boss', 'factory_candidate_files', await named())).toMatchObject({ files: [{ path: 'plum.txt' }] });
  const file = await call('boss', 'factory_candidate_files', { ...await named(), path: 'plum.txt' }) as unknown as { base64: string };
  expect(Buffer.from(file.base64, 'base64').toString()).toBe('Plum skin blushes');
  expect(await call('rita', 'factory_workflow', { action: 'packet', ...await named() })).toMatchObject({ candidate: { id: 'plum-poem-1' } });
});

it.each([[{}], [{ candidateId: 'pears' }]])('says what there is when nothing fits: %j', async (named) => {
  await expect(call('boss', 'factory_candidate_files', named)).rejects.toThrow('Handed in now: candidateId "plum-poem-1" (task plums).');
});
