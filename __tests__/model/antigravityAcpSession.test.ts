import path from 'node:path';
import os from 'node:os';
import { promises as fs } from 'node:fs';
import type OpenAI from 'openai';

let mockDataDir = '';
jest.mock('@/utils/workspace', () => ({ getWorkspaceDataDir: () => mockDataDir, getCurrentWorkspace: () => 'test' }));
import {
  ANTIGRAVITY_SESSION_TTL_MS, antigravityHistoryHash, antigravitySessionPrefix, antigravitySessionsRoot,
  findAntigravityResume, openAntigravitySession, parseAntigravitySessionRecord, sweepAntigravitySessions, _resetAntigravitySessionSweepForTests,
} from '@/backend/services/model/adapters/antigravityAcpSession';

type Message = OpenAI.ChatCompletionMessageParam;
let temporary: string;
beforeEach(async () => {
  temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-antigravity-acp-session-'));
  mockDataDir = path.join(temporary, 'data');
});
afterEach(async () => {
  await _resetAntigravitySessionSweepForTests();
  await fs.rm(temporary, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const first: Message[] = [{ role: 'system', content: 'Be brief.' }, { role: 'user', content: 'Remember apple.' }];
const answer: Message[] = [{ role: 'assistant', content: 'Noted.' }];
const prefix = antigravitySessionPrefix({ systemPrompt: 'Be brief.', model: 'gemini', tools: [], credential: 'key-0123456789abcdef01234567' });
const SESSION = 'a4789f0f-5d90-42ad-9d89-1b5b47afb8ac';
const PROFILE = 'key-0123456789abcdef01234567';
const checkpoint = () => ({
  profileId: PROFILE, acpSessionId: SESSION, prefixHash: prefix, seenMessageCount: 3, leadingSystemMessageCount: 1,
  historyHash: antigravityHistoryHash([...first, ...answer], 1),
});
const checkpointFile = (root: string) => fs.readdir(root).then(names => names.filter(name => name.endsWith('.json')).map(name => path.join(root, name)));

test('a saved checkpoint survives a restart and resumes the same ACP session with only the new messages', async () => {
  const opened = await openAntigravitySession('conversation-1', 'node-1');
  expect(opened?.record).toBeUndefined();
  await opened!.save(checkpoint());
  await opened!.release();
  jest.resetModules();
  const reloaded = jest.requireActual<typeof import('@/backend/services/model/adapters/antigravityAcpSession')>('@/backend/services/model/adapters/antigravityAcpSession');
  const again = await reloaded.openAntigravitySession('conversation-1', 'node-1');
  expect(again!.record).toMatchObject({ version: 2, ...checkpoint() });
  const next: Message = { role: 'user', content: 'Which fruit?' };
  // Ids and timestamps added by the caller do not change the consumed history.
  const stored: Message[] = [...first, Object.assign({}, answer[0], { id: 'm_1', timestamp: 5 }), next];
  expect(reloaded.findAntigravityResume(again!.record, { prefixHash: prefix, profileId: PROFILE, messages: stored, leadingSystemMessageCount: 1 }))
    .toEqual({ acpSessionId: SESSION, delta: [next] });
  await again!.release();
});

test('a checkpoint is dropped before the turn prompts and only a clean turn saves it again', async () => {
  const opened = await openAntigravitySession('conversation-1', 'node-1');
  await opened!.save(checkpoint());
  await opened!.release();
  const turn = await openAntigravitySession('conversation-1', 'node-1');
  expect(turn!.record).toBeDefined();
  await turn!.forget();
  expect(await checkpointFile(antigravitySessionsRoot())).toEqual([]);
  // A crash now: the next run finds nothing to resume and sends the whole conversation.
  await turn!.release();
  expect((await openAntigravitySession('conversation-1', 'node-1'))!.record).toBeUndefined();
});

const edited: Message[] = [first[0], { role: 'user', content: 'Remember pear.' }, ...answer, { role: 'user', content: 'Which fruit?' }];
test.each<[string, { prefixHash?: string; profileId?: string; messages?: Message[]; leadingSystemMessageCount?: number; now?: number }]>([
  ['changed instructions, model, effort or tools', { prefixHash: 'other' }],
  ['another sign-in or key', { profileId: 'account' }],
  ['an edited earlier message', { messages: edited }],
  ['a shortened history', { messages: [...first, ...answer] }],
  ['another leading system message', { leadingSystemMessageCount: 2 }],
  ['an idle day', { now: Date.now() + 2 * ANTIGRAVITY_SESSION_TTL_MS }],
])('%s sends the full conversation to a new session', (_name, change) => {
  const record = { ...checkpoint(), version: 2 as const, updatedAt: Date.now() };
  const current = { prefixHash: prefix, profileId: PROFILE, messages: [...first, ...answer, { role: 'user', content: 'Which fruit?' }] as Message[],
    leadingSystemMessageCount: 1, ...change };
  expect(findAntigravityResume(record, current)).toBeUndefined();
});

test('print-mode (v1) checkpoints and malformed records are ignored', () => {
  expect(parseAntigravitySessionRecord({ version: 1, conversationId: SESSION, prefixHash: prefix, historyHash: 'x', seenMessageCount: 1, leadingSystemMessageCount: 0, updatedAt: 1 })).toBeUndefined();
  expect(parseAntigravitySessionRecord({ ...checkpoint(), version: 2, updatedAt: 1, acpSessionId: '../escape' })).toBeUndefined();
  expect(parseAntigravitySessionRecord({ ...checkpoint(), version: 2, updatedAt: 1, profileId: 'someone-else' })).toBeUndefined();
  expect(parseAntigravitySessionRecord({ ...checkpoint(), version: 2, updatedAt: 1 })).toMatchObject({ acpSessionId: SESSION });
});

test('one run holds a node\'s checkpoint at a time; others use a one-off session, and a crashed holder heals', async () => {
  const held = await openAntigravitySession('conversation-1', 'node-1');
  expect(held).toBeDefined();
  expect(await openAntigravitySession('conversation-1', 'node-1')).toBeUndefined();
  expect(await openAntigravitySession('conversation-1', 'node-2')).toBeDefined();
  await held!.release();
  const reopened = await openAntigravitySession('conversation-1', 'node-1');
  await reopened!.save(checkpoint());
  await reopened!.release();
  const [record] = await checkpointFile(antigravitySessionsRoot());
  const lock = record.replace(/\.json$/, '.lock');
  await fs.writeFile(lock, JSON.stringify({ pid: process.ppid, at: Date.now() }));
  expect(await openAntigravitySession('conversation-1', 'node-1')).toBeUndefined();
  await fs.writeFile(lock, JSON.stringify({ pid: 2 ** 30, at: Date.now() }));
  const healed = await openAntigravitySession('conversation-1', 'node-1');
  expect(healed).toBeDefined();
  await healed!.release();
});

test('cleanup removes idle checkpoints and keeps the ones in use', async () => {
  const idle = await openAntigravitySession('conversation-1', 'idle');
  await idle!.save(checkpoint());
  await idle!.release();
  const active = await openAntigravitySession('conversation-1', 'active');
  await active!.save(checkpoint());
  expect(await checkpointFile(antigravitySessionsRoot())).toHaveLength(2);
  await sweepAntigravitySessions(Date.now() + ANTIGRAVITY_SESSION_TTL_MS + 60_000);
  expect(await checkpointFile(antigravitySessionsRoot())).toHaveLength(1);
  await active!.release();
  await sweepAntigravitySessions();
  expect(await checkpointFile(antigravitySessionsRoot())).toHaveLength(1);
});
