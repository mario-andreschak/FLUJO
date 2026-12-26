/** @jest-environment node */
/** The date of a meeting is that of the last thing that happened in it. Looking at it changes nothing. */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NextRequest } from 'next/server';
import type { FlowRunInput } from '@/backend/execution/flow/runFlow';
import type { MeetingRecord, MeetingSummary } from '@/shared/types/meeting';

let answer: (signal?: AbortSignal) => Promise<string>;

jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: async () => null }));
jest.mock('@/backend/execution/flow/runFlow', () => ({
  runFlow: async (input: FlowRunInput) => {
    const content = await answer(input.abortSignal);
    const messages = [...input.messages ?? [], { id: `answer-${input.runId}`, role: 'assistant', content, timestamp: Date.now() }];
    return {
      status: 'completed', conversationId: input.conversationId, runId: 'run', outputText: content, messages,
      sharedState: { messages, meetingTurn: { ...input.meetingTurn, actions: [] } },
    };
  },
}));

import { GET as look } from '@/app/v1/meetings/[meetingId]/route';
import { GET as list } from '@/app/v1/meetings/route';
import { meetingEngine } from '@/backend/execution/meeting';
import { flowService } from '@/backend/services/flow';
import { appendMeetingEvent, readMeetingEvents } from '@/backend/services/meetings/eventLog';
import { getMeeting } from '@/backend/services/meetings/store';
import { waitUntil } from '../helpers/waitFor';

let dataDir: string;
let made = 0;

const fileOf = async (id: string) => path.join(dataDir, (await fs.readdir(dataDir, { recursive: true }))
  .find((file) => path.basename(file) === `${id}.json` && path.basename(path.dirname(file)) === 'meetings')!);
const savedFile = async (id: string) => {
  const file = await fs.open(await fileOf(id));
  try {
    return { text: await file.readFile('utf8'), writtenAt: (await file.stat()).mtimeMs };
  } finally {
    await file.close();
  }
};
const putBack = async (id: string, change: (meeting: MeetingRecord) => void) => {
  const file = await fileOf(id);
  const meeting = JSON.parse(await fs.readFile(file, 'utf8')) as MeetingRecord;
  change(meeting);
  await fs.writeFile(file, JSON.stringify(meeting));
};
const lastEventAt = async (id: string) => (await readMeetingEvents(id)).at(-1)!.timestamp;
const open = async (id: string, query = '') => {
  const response = await look(new Request(`http://localhost/v1/meetings/${id}${query}`), { params: Promise.resolve({ meetingId: id }) });
  return (await response.json() as { meeting: MeetingRecord }).meeting;
};
const inTheList = async () => (await (await list(new NextRequest('http://localhost/v1/meetings'))).json() as MeetingSummary[])
  .map(({ id, updatedAt }) => ({ id, updatedAt }));

async function begin(answers: typeof answer, mode?: 'consult'): Promise<string> {
  answer = answers;
  const id = `dated-${process.pid}-${made += 1}`;
  await meetingEngine.create({
    id, title: 'Which name?', openingPrompt: 'Which name?', policy: { maxRounds: 1 }, mode,
    participants: [{ name: 'Ada', flowId: 'flow-ada' }, { name: 'Ben', flowId: 'flow-ben' }],
  });
  return id;
}

const ways: Record<'completed' | 'cancelled' | 'error', () => Promise<string>> = {
  async completed() {
    const id = await begin(async () => 'FLUJO');
    await meetingEngine.runToCompletion(id);
    return id;
  },
  async cancelled() {
    let asked = false;
    const id = await begin((signal) => new Promise((_resolve, reject) => {
      asked = true;
      signal!.throwIfAborted();
      signal!.addEventListener('abort', () => reject(new Error('stopped')));
    }));
    const over = meetingEngine.runToCompletion(id);
    await waitUntil(() => asked);
    await meetingEngine.cancel(id);
    await over;
    return id;
  },
  async error() {
    const id = await begin(async () => { throw new Error('No answer.'); });
    await meetingEngine.runToCompletion(id).catch(() => undefined);
    return id;
  },
};
const ended = async (way: keyof typeof ways) => {
  const id = await ways[way]();
  await waitUntil(() => !meetingEngine.isRunning(id));
  expect((await getMeeting(id))?.status).toBe(way);
  return id;
};

beforeEach(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-dates-'));
  process.env.FLUJO_DATA_DIR = dataDir;
  jest.spyOn(flowService, 'getFlow').mockImplementation(async (id: string) => ({
    id, name: id, nodes: [{ id: `${id}-start`, type: 'start', data: { type: 'start' } }], edges: [],
  }) as never);
});

afterEach(() => jest.restoreAllMocks());

it('stays as it is, with its date and its place in the list, however often somebody looks at it', async () => {
  const ids = [await ended('completed'), await ended('cancelled'), await ended('error')];
  const files = await Promise.all(ids.map(savedFile));
  const listed = await inTheList();
  expect(listed.map(({ id }) => id)).toEqual([...ids].reverse());

  for (const id of [...ids, ...ids]) {
    await open(id);
    await open(id, '?events=none');
  }

  expect(await Promise.all(ids.map(savedFile))).toEqual(files);
  expect(await inTheList()).toEqual(listed);
  for (const { id, updatedAt } of listed) expect(updatedAt).toBe(await lastEventAt(id));
});

it('keeps its date when it gets another name', async () => {
  const id = await ended('completed');
  await meetingEngine.rename(id, 'The name');
  expect(await getMeeting(id)).toMatchObject({ title: 'The name', updatedAt: await lastEventAt(id) });
});

it('gets the end that is not written into it yet, with the time of that end', async () => {
  const id = await ended('completed');
  const end = (await readMeetingEvents(id)).findLast(({ type }) => type === 'meeting:completed')!;
  await putBack(id, (meeting) => {
    Object.assign(meeting, { status: 'running', phase: 'discussion', lastEventSeq: end.seq - 1, updatedAt: end.timestamp - 5 });
    delete meeting.completedAt;
  });

  expect(await open(id)).toMatchObject({ status: 'completed', completedAt: end.timestamp, lastEventSeq: end.seq, updatedAt: end.timestamp });
  const healed = await savedFile(id);
  await open(id);
  expect(await savedFile(id)).toEqual(healed);
});

it('puts the wrong dates of an older version right by itself, once', async () => {
  const [looked, unread, goneOn] = [await ended('completed'), await ended('cancelled'), await ended('error')];
  const today = Date.now() + 60_000;
  await putBack(looked, (meeting) => { meeting.updatedAt = today; });
  await putBack(unread, (meeting) => { meeting.completedAt! -= 3; meeting.updatedAt += 2; });
  await appendMeetingEvent(goneOn, {
    type: 'participant:joined', audience: 'public', participantId: 'cleo', participantName: 'Cleo', role: 'participant',
  });
  await putBack(goneOn, (meeting) => { meeting.updatedAt = today; });

  await meetingEngine.healMeetings();
  const dates = async () => Promise.all([looked, unread, goneOn].map(async (id) => (await getMeeting(id))!.updatedAt));
  const right = await Promise.all([looked, unread, goneOn].map(lastEventAt));
  await waitUntil(async () => JSON.stringify(await dates()) === JSON.stringify(right));
  expect((await getMeeting(unread))!.completedAt).toBe(right[1]);
});
