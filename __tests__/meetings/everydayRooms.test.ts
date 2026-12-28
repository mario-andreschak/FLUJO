/** @jest-environment node */
/**
 * Everyday combinations in meetings, second opinions and AI teams:
 * the page's own store and services against the real FLUJO server,
 * real routes, real runs, real files and restarts. Only the AI is played.
 */
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { newAgent } from '@/frontend/components/Agents/create/newAgent';
import { createChatStore, type ChatStore } from '@/frontend/chat/store';
import { personasService } from '@/frontend/services/personas';
import { rolesService } from '@/frontend/services/roles';
import type { ChatSetup, FileReference } from '@/shared/types/chatPage';
import type { MeetingPlan } from '@/shared/types/meeting';
import type { Model } from '@/shared/types/model';
import { StandInDevice } from '../frontend/chat/standInServer';
import { RealChatServer, realSetup } from '../helpers/realChatServer';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(45_000);

interface Row {
  what: string;
  state: string;
  run: () => Promise<void>;
}

let flujo: RealChatServer;
let page: ChatStore;
let leavePage: () => void;
let seq = 0;
const nextId = (prefix: string) => `${prefix}-${(seq += 1)}`;

const longFileOf = (marker: string) => `${'H'.repeat(401_000)}\n${marker}\n`;

async function ensureSecondAi(id = 'played-two'): Promise<void> {
  const models = (await (await fetch('/api/model')).json()) as Model[];
  if (models.some(m => m.id === id)) return;
  const played = models.find(m => m.id === 'played')!;
  const res = await fetch('/api/model', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id,
      name: 'Played Two',
      provider: 'openai',
      adapter: 'openai',
      ApiKey: 'played',
      baseUrl: played.baseUrl,
    } satisfies Model),
  });
  expect(res.status).toBe(201);
}

async function uploadBytes(name: string, body: Buffer | string, type: string): Promise<FileReference> {
  const id = randomUUID();
  const bytes = typeof body === 'string' ? Buffer.from(body, 'utf8') : body;
  const up = await fetch(`/api/uploads/${id}?offset=0&size=${bytes.byteLength}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: new Uint8Array(bytes),
  });
  expect(up.status).toBe(200);
  const res = await fetch(`/api/chat/attachments/${id}?${new URLSearchParams({ name, type })}`, {
    method: 'PUT',
  });
  expect(res.status).toBe(200);
  return (await res.json()) as FileReference;
}

function lastUriFor(needle: string): string {
  const prompt = [...flujo.ai.told].reverse().find(entry => entry.includes(needle)) ?? '';
  const match = /flujo:\/\/run\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+/.exec(prompt);
  if (!match) throw new Error(`No flujo://run URI found in prompt matching "${needle}"`);
  return match[0];
}

const saidIn = async (chatId: string) =>
  (await flujo.api().openChat(chatId, {})).messages.flatMap(({ agentMessage, content }) =>
    agentMessage ? [`${agentMessage.senderName}: ${String(content)}`] : [],
  );

const wait = (reached: () => boolean | Promise<boolean>, waitingFor: string) =>
  waitUntil(reached, { timeoutMs: 8_000, waitingFor });

async function answerAi(needle: string, said: Parameters<RealChatServer['ai']['goOn']>[1] = 'Done.'): Promise<void> {
  try {
    await wait(() => flujo.ai.isThinkingAbout(needle), `AI prompt "${needle}"`);
  } catch (error) {
    const snippets = flujo.ai.open.map(o => o.text.slice(0, 300)).join(' || ');
    throw new Error(`${error instanceof Error ? error.message : String(error)} [open=${flujo.ai.open.length}: ${snippets}]`);
  }
  await flujo.ai.goOn(needle, said);
}

const roomEnds = (chatId: string) =>
  wait(async () => (await flujo.api().openChat(chatId, {})).run === undefined, `${chatId} to finish running`);

async function personasAtRest(): Promise<void> {
  await flujo.rest();
  const dispatcher = () =>
    flujo.part<typeof import('@/backend/services/enduringAgents/personaDispatcher')>(
      'backend/services/enduringAgents/personaDispatcher',
    );
  await wait(
    async () =>
      (await dispatcher().listPersonaFlowDispatches()).every(
        ({ state }) => state !== 'queued' && state !== 'running',
      ),
    'agents with memory to finish',
  );
  await flujo
    .part<typeof import('@/backend/services/enduringAgents/behaviorMaintenance')>(
      'backend/services/enduringAgents/behaviorMaintenance',
    )
    .reconcileBehaviorMaintenanceRuns();
  await flujo.rest();
}

async function createMemoryAgent(name: string, memory: string) {
  const role = await rolesService.create({
    name: `${name} Role ${seq}`,
    prompt: `You are ${name}.`,
  });
  const { persona } = await personasService.create({
    name,
    mission: `Help as ${name}`,
    roleVersionId: role.currentVersionId,
    interruptionPolicy: 'queue',
    appRefs: [],
    behaviorFlowRefs: [],
    idempotencyKey: randomUUID(),
    initialMemories: [{ content: memory }],
  });
  return persona;
}

async function bootUltrateam(): Promise<void> {
  await flujo
    .part<typeof import('@/backend/services/ultrateam')>('backend/services/ultrateam')
    .sweepUltrateamRuntime();
}

async function restartFlujo(): Promise<void> {
  leavePage();
  await flujo.restart();
  await bootUltrateam();
  page = createChatStore(flujo.api(), new StandInDevice().storage());
  leavePage = page.start();
}

beforeAll(async () => {
  Object.assign(globalThis, {
    window: Object.assign(new EventTarget(), { location: new URL('http://localhost') }),
    document: Object.assign(new EventTarget(), { visibilityState: 'visible' }),
    requestAnimationFrame: setTimeout,
    cancelAnimationFrame: clearTimeout,
  });
  flujo = await RealChatServer.start();
  await ensureSecondAi();
  await bootUltrateam();
});

afterAll(() => flujo.close());

beforeEach(() => {
  page = createChatStore(flujo.api(), new StandInDevice().storage());
  leavePage = page.start();
});

afterEach(async () => {
  leavePage();
  flujo.ai.thinks = false;
  flujo.ai.finishAll();
  await flujo.rest();
});

const rows: Row[] = [
  {
    what: 'sends a large document into a meeting and into a chat whose second opinion becomes a meeting',
    state: 'participants read the stored file with read_resource across promotion and restart',
    run: async () => {
      // 1. Direct meeting with a >400 KB text file whose tail is stored in flujo://run/...
      const meetingChat = nextId('doc-meeting');
      const planDoc = await uploadBytes('plan.txt', longFileOf('Roadmap line 150'), 'text/plain');
      const plan: MeetingPlan = {
        participants: [
          { id: 'ada', name: 'Ada', flowId: 'agent' },
          { id: 'ben', name: 'Ben', modelId: 'played-two' },
        ],
        policy: { maxRounds: 1 },
      };
      const meetingSetup: ChatSetup = {
        answerer: { kind: 'meeting', id: 'meeting', name: '' },
        apps: [],
        level: 'never',
        meeting: plan,
      };

      flujo.ai.thinks = true;
      await flujo.api().sendMessage(meetingChat, {
        clientId: 'm-doc-1',
        text: 'Read Roadmap line 150 in plan.txt and tell me what it says.',
        files: [planDoc],
        when: 'now',
        setup: meetingSetup,
      });

      await wait(() => flujo.ai.isThinkingAbout('You are Ada'), 'Ada prompt');
      const meetingFileUri = lastUriFor('You are Ada');
      await answerAi('You are Ada', [
        { name: 'read_resource', args: { uri: meetingFileUri, search_text: 'Roadmap line 150' } },
      ]);
      await wait(() => flujo.ai.isThinkingAbout('Roadmap line 150'), 'Ada turn after read_resource');
      expect([...flujo.ai.told].at(-1)).not.toContain('is not part of this run');
      await answerAi('Roadmap line 150', 'Ada read Roadmap line 150.');

      await answerAi('You are Ben', [
        { name: 'read_resource', args: { uri: meetingFileUri, search_text: 'Roadmap line 150' } },
      ]);
      await wait(() => flujo.ai.isThinkingAbout('Roadmap line 150'), 'Ben turn after read_resource');
      expect([...flujo.ai.told].at(-1)).not.toContain('is not part of this run');
      await answerAi('Roadmap line 150', 'Ben verified Roadmap line 150.');
      await roomEnds(meetingChat);
      expect(await saidIn(meetingChat)).toEqual([
        'Ada: Ada read Roadmap line 150.',
        'Ben: Ben verified Roadmap line 150.',
      ]);

      // 2. Chat with a >400 KB file -> Ask another AI (second opinion) -> Continue as a meeting
      const originChat = nextId('doc-origin');
      const specDoc = await uploadBytes('spec.txt', longFileOf('Architecture line 175'), 'text/plain');
      flujo.ai.thinks = false;
      await flujo.api().sendMessage(originChat, {
        clientId: 'o-doc-1',
        text: 'Check spec.txt.',
        files: [specDoc],
        when: 'now',
        setup: realSetup,
      });
      await roomEnds(originChat);

      page.openChat(originChat);
      const stopFollowingOpinions = page.followWork(originChat, 'opinions');
      try {
        await wait(() => page.getState().chats.get(originChat)?.setup !== undefined, 'origin chat to open on page');

        flujo.ai.thinks = true;
        await page.askAnotherAi(originChat, 'o-doc-1', {
          answerers: [{ kind: 'agent', id: 'agent', name: 'Guest' }],
          question: 'Verify Architecture line 175 in spec.txt.',
        });

        await wait(
          () => flujo.ai.isThinkingAbout('Verify Architecture line 175 in spec.txt.'),
          'second-opinion Guest prompt',
        );
        const originFileUri = lastUriFor('Verify Architecture line 175 in spec.txt.');
        await answerAi('Verify Architecture line 175 in spec.txt.', [
          { name: 'read_resource', args: { uri: originFileUri, search_text: 'Architecture line 175' } },
        ]);
        await wait(() => flujo.ai.isThinkingAbout('Architecture line 175'), 'Guest turn after read_resource');
        expect([...flujo.ai.told].at(-1)).not.toContain('is not part of this run');
        await answerAi('Architecture line 175', 'Guest confirmed Architecture line 175.');

        await wait(
          () => page.getState().work.get(originChat)?.opinions?.[0]?.state === 'answered',
          'second opinion to finish on page',
        );
        const opinionId = page.getState().work.get(originChat)!.opinions![0]!.id;

        // Continue the second opinion as a meeting and let the host seat read the origin chat's file too
        await page.actOnSecondOpinion(originChat, opinionId, 'make-meeting');
        const hostName = (await flujo.api().meeting(opinionId)).participants[1]!.name;
        await page.goOnWithMeeting(opinionId, 1);

        await answerAi('You are Guest', 'Guest stands by line 175.');
        await answerAi(`You are ${hostName}`, [
          { name: 'read_resource', args: { uri: originFileUri, search_text: 'Architecture line 175' } },
        ]);
        await wait(() => flujo.ai.isThinkingAbout('Architecture line 175'), 'promoted host turn after read_resource');
        expect([...flujo.ai.told].at(-1)).not.toContain('is not part of this run');
        await answerAi('Architecture line 175', 'Host also read Architecture line 175.');
        await roomEnds(opinionId);

        stopFollowingOpinions();
        await restartFlujo();
        expect(await saidIn(meetingChat)).toEqual([
          'Ada: Ada read Roadmap line 150.',
          'Ben: Ben verified Roadmap line 150.',
        ]);
        expect(await saidIn(opinionId)).toContain(`${hostName}: Host also read Architecture line 175.`);
      } finally {
        stopFollowingOpinions();
      }
    },
  },
  {
    what: 'continues a second opinion as a meeting in a chat with an agent with memory',
    state: 'promoted meeting includes the memory agent with its memories across rounds and restart',
    run: async () => {
      let stopFollowingOpinions = () => undefined;
      try {
        const maya = await createMemoryAgent('Maya', 'Release day is Friday.');
        const mayaChat = nextId('maya-consult');
        await personasService.startConversation({
          id: mayaChat,
          title: 'Release talk with Maya',
          flowId: null,
          personaTargetId: maya.id,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        });

        flujo.ai.thinks = false;
        await flujo.api().sendMessage(mayaChat, {
          clientId: 'maya-m1',
          text: 'Should we ship on Thursday?',
          when: 'after',
          setup: {
            answerer: { kind: 'memory', id: maya.id, name: maya.name },
            apps: [],
            level: 'never',
          },
        });
        await personasAtRest();
        await roomEnds(mayaChat);

        page.openChat(mayaChat);
        stopFollowingOpinions = page.followWork(mayaChat, 'opinions');
        await wait(() => page.getState().chats.get(mayaChat)?.setup !== undefined, 'Maya chat to open on page');

        flujo.ai.thinks = true;
        await page.askAnotherAi(mayaChat, 'maya-m1', {
          answerers: [{ kind: 'agent', id: 'agent', name: 'Critic' }],
          question: 'What risks do you see?',
        });
        await answerAi('What risks do you see?', 'Shipping Thursday skips staging.');
        await wait(
          () => page.getState().work.get(mayaChat)?.opinions?.[0]?.state === 'answered',
          'Critic second opinion to finish',
        );
        const opinionId = page.getState().work.get(mayaChat)!.opinions![0]!.id;

        await page.actOnSecondOpinion(mayaChat, opinionId, 'make-meeting');

        const promoted = await flujo.api().meeting(opinionId);
        expect(promoted.participants.map(p => ({ name: p.name, personaId: p.personaId }))).toEqual([
          { name: 'Critic', personaId: undefined },
          { name: 'Maya', personaId: maya.id },
        ]);

        await page.goOnWithMeeting(opinionId, 1);
        let sawMemory = false;
        await wait(async () => {
          if (flujo.ai.isThinkingAbout('Release day is Friday.')) {
            sawMemory = true;
            await flujo.ai.goOn('Release day is Friday.', 'Maya confirms release day is Friday.');
          } else if (flujo.ai.isThinkingAbout('You are Critic')) {
            await flujo.ai.goOn('You are Critic', 'Critic agrees Friday is safer.');
          } else if (flujo.ai.open.length > 0) {
            await flujo.ai.goOn('', 'Maya confirms release day is Friday.');
          }
          const spoken = await saidIn(opinionId);
          return (
            spoken.includes('Critic: Critic agrees Friday is safer.') &&
            spoken.includes('Maya: Maya confirms release day is Friday.')
          );
        }, 'Critic and Maya to speak in promoted meeting');
        expect(sawMemory).toBe(true);
        flujo.ai.thinks = false;
        flujo.ai.finishAll();
        await roomEnds(opinionId);
        await personasAtRest();

        stopFollowingOpinions();
        stopFollowingOpinions = () => undefined;
        await restartFlujo();

        const afterRestart = await flujo.api().meeting(opinionId);
        expect(afterRestart.participants.map(p => ({ name: p.name, personaId: p.personaId }))).toEqual([
          { name: 'Critic', personaId: undefined },
          { name: 'Maya', personaId: maya.id },
        ]);
        expect(await saidIn(opinionId)).toEqual(
          expect.arrayContaining([
            'Critic: Shipping Thursday skips staging.',
            'Critic: Critic agrees Friday is safer.',
            'Maya: Maya confirms release day is Friday.',
          ]),
        );
      } finally {
        stopFollowingOpinions();
        flujo.ai.thinks = false;
        flujo.ai.finishAll();
        await personasAtRest().catch(() => undefined);
      }
    },
  },
  {
    what: 'continues a second opinion as a meeting in a chat with a chosen folder',
    state: 'promoted meeting room and its participants keep the working folder across rounds and restart',
    run: async () => {
      const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-promoted-folder-'));
      await fs.writeFile(path.join(folder, 'notes.txt'), 'Folder secret 77', 'utf8');
      const projectStore = () =>
        flujo.part<typeof import('@/backend/services/projects/projectStore')>('backend/services/projects/projectStore');
      const project = await projectStore().addProject(folder);
      let stopFollowingOpinions = () => undefined;
      try {
        const { flowService } = flujo.part<typeof import('@/backend/services/flow')>('backend/services/flow');
        const folderAgent = newAgent('FolderHelper', {
          name: 'Reader',
          model: { id: 'played', name: 'played', provider: 'openai', adapter: 'openai', ApiKey: 'played' },
          instructions: 'You read project files.',
          apps: [{ server: 'filesystem', name: 'filesystem', tools: ['read_file', 'write_file'] }],
        });
        await flowService.saveFlow(folderAgent);
        const folderAgentId = folderAgent.id;

        const folderChat = nextId('folder-consult');
        flujo.ai.thinks = false;
        await flujo.api().sendMessage(folderChat, {
          clientId: 'fc-1',
          text: 'Draft the release checklist.',
          when: 'now',
          setup: {
            answerer: { kind: 'agent', id: folderAgentId, name: 'FolderHelper' },
            apps: [],
            folder: { path: folder, name: path.basename(folder) },
            level: 'never',
          },
        });
        await roomEnds(folderChat);

        page.openChat(folderChat);
        stopFollowingOpinions = page.followWork(folderChat, 'opinions');
        await wait(() => page.getState().chats.get(folderChat)?.setup !== undefined, 'folder chat to open');

        flujo.ai.thinks = true;
        await page.askAnotherAi(folderChat, 'fc-1', {
          answerers: [{ kind: 'agent', id: 'agent', name: 'Auditor' }],
          question: 'Review our checklist.',
        });
        await answerAi('Review our checklist.', 'Looks reasonable so far.');
        await wait(
          () => page.getState().work.get(folderChat)?.opinions?.[0]?.state === 'answered',
          'Auditor opinion to finish',
        );
        const opinionId = page.getState().work.get(folderChat)!.opinions![0]!.id;

        await page.actOnSecondOpinion(folderChat, opinionId, 'make-meeting');
        expect((await flujo.api().openChat(opinionId, {})).setup?.folder?.path).toBe(folder);

        const { encodeToolName } = flujo.part<typeof import('@/backend/execution/flow/handlers/toolNamespace')>(
          'backend/execution/flow/handlers/toolNamespace',
        );
        const readFileTool = encodeToolName('filesystem', 'read_file');

        const hostName = (await flujo.api().meeting(opinionId)).participants[1]!.name;
        expect(hostName).toBe('FolderHelper');
        await page.goOnWithMeeting(opinionId, 1);
        await answerAi('You are Auditor', 'Auditor awaits folder check.');
        await answerAi(`You are ${hostName}`, [{ name: readFileTool, args: { path: 'notes.txt' } }]);
        await wait(() => flujo.ai.isThinkingAbout('Folder secret 77'), 'host seat reading notes.txt in folder');
        await answerAi('Folder secret 77', 'Host read Folder secret 77.');
        await roomEnds(opinionId);

        stopFollowingOpinions();
        stopFollowingOpinions = () => undefined;
        await restartFlujo();

        expect((await flujo.api().openChat(opinionId, {})).setup?.folder?.path).toBe(folder);
        expect(await saidIn(opinionId)).toContain(`${hostName}: Host read Folder secret 77.`);
      } finally {
        stopFollowingOpinions();
        flujo.ai.thinks = false;
        flujo.ai.finishAll();
        await projectStore().removeProject(project).catch(() => undefined);
        await fs.rm(folder, { recursive: true, force: true }).catch(() => undefined);
      }
    },
  },
];

describe('everyday work in meetings, second opinions and AI teams', () => {
  it.each(rows)('$what ($state)', async ({ run }) => {
    await run();
  });
});
