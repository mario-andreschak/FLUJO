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
import { actOnTeam, readTask, readTeam } from '@/frontend/components/Ultrateam/api';
import { createChatStore, type ChatStore } from '@/frontend/chat/store';
import { chatService } from '@/frontend/services/chat';
import { personasService } from '@/frontend/services/personas';
import { rolesService } from '@/frontend/services/roles';
import type { ChatSetup, FileReference } from '@/shared/types/chatPage';
import type { MeetingPlan } from '@/shared/types/meeting';
import type { Model } from '@/shared/types/model';
import { StandInDevice } from '../frontend/chat/standInServer';
import { RealChatServer, realSetup } from '../helpers/realChatServer';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(180_000);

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
  waitUntil(reached, { waitingFor });

async function answerAi(needle: string, said: Parameters<RealChatServer['ai']['goOn']>[1] = 'Done.'): Promise<void> {
  try {
    await wait(() => flujo.ai.isThinkingAbout(needle), `AI prompt "${needle}"`);
  } catch (error) {
    const recent = flujo.ai.told.slice(-3).map(s => s.slice(-220)).join(' || ');
    throw new Error(`${error instanceof Error ? error.message : String(error)} [open=${flujo.ai.thinkersAbout('')}, recent=${recent}]`);
  }
  await flujo.ai.goOn(needle, said);
}

/** Only who looked into the stored file reads this. In a meeting several are asked at the same time, and all of them have the question. */
const SEARCHED = 'Literal, case-sensitive matches in this stored result';

const roomEnds = (chatId: string) =>
  wait(
    async () => {
      const snap = await flujo.api().openChat(chatId, {});
      if (snap.run !== undefined || snap.outbox.some(entry => entry.state === 'waiting')) return false;
      if (snap.setup?.answerer.kind !== 'meeting') return snap.messages.length > 0;
      const meeting = await flujo.api().meeting(chatId).catch(() => undefined);
      return meeting !== undefined && meeting.status !== 'draft' && meeting.status !== 'running';
    },
    `${chatId} to finish running`,
  );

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

async function killInMemoryTeamsForRestart(): Promise<void> {
  const map = (
    globalThis as {
      __flujoUltrateams?: Map<
        string,
        {
          busy: Map<string, unknown>;
          loops: Map<string, AbortController>;
          team: { close: () => Promise<void> };
        }
      >;
    }
  ).__flujoUltrateams;
  if (!map) return;
  for (const live of map.values()) {
    for (const [name, ctrl] of live.loops) {
      if (!live.busy.has(name)) ctrl.abort();
    }
    await live.team.close().catch(() => undefined);
  }
  map.clear();
}

async function restartFlujo(): Promise<void> {
  leavePage();
  await killInMemoryTeamsForRestart();
  await flujo.restart();
  await bootUltrateam();
  page = createChatStore(flujo.api(), new StandInDevice().storage());
  leavePage = page.start();
}

beforeAll(async () => {
  Object.assign(globalThis, {
    window: Object.assign(new EventTarget(), { location: new URL('http://localhost') }),
    document: Object.assign(new EventTarget(), { visibilityState: 'visible', documentElement: { lang: 'en' } }),
    requestAnimationFrame: setTimeout,
    cancelAnimationFrame: clearTimeout,
  });
  flujo = await RealChatServer.start();
  await ensureSecondAi();
  await bootUltrateam();
});

afterAll(async () => {
  await killInMemoryTeamsForRestart();
  await flujo.close();
});

beforeEach(() => {
  page = createChatStore(flujo.api(), new StandInDevice().storage());
  leavePage = page.start();
});

afterEach(async () => {
  leavePage();
  flujo.ai.thinks = false;
  flujo.ai.finishAll();
  const ultrateam = flujo.part<typeof import('@/backend/services/ultrateam')>('backend/services/ultrateam');
  for (const team of await ultrateam.listUltrateams().catch(() => [])) {
    if (!ultrateam.hasUltrateamEnded(team)) await ultrateam.stopUltrateam(team.teamId).catch(() => null);
  }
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
      await wait(() => flujo.ai.isThinkingAbout(SEARCHED), 'Ada turn after read_resource');
      expect([...flujo.ai.told].at(-1)).not.toContain('is not part of this run');
      await answerAi(SEARCHED, 'Ada read Roadmap line 150.');

      await answerAi('You are Ben', [
        { name: 'read_resource', args: { uri: meetingFileUri, search_text: 'Roadmap line 150' } },
      ]);
      await wait(() => flujo.ai.isThinkingAbout(SEARCHED), 'Ben turn after read_resource');
      expect([...flujo.ai.told].at(-1)).not.toContain('is not part of this run');
      await answerAi(SEARCHED, 'Ben verified Roadmap line 150.');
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
        await wait(() => flujo.ai.isThinkingAbout(SEARCHED), 'Guest turn after read_resource');
        expect([...flujo.ai.told].at(-1)).not.toContain('is not part of this run');
        await answerAi(SEARCHED, 'Guest confirmed Architecture line 175.');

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
        await wait(() => flujo.ai.isThinkingAbout(SEARCHED), 'promoted host turn after read_resource');
        expect([...flujo.ai.told].at(-1)).not.toContain('is not part of this run');
        await answerAi(SEARCHED, 'Host also read Architecture line 175.');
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
      let stopFollowingOpinions: () => void = () => undefined;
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
          } else if (flujo.ai.thinkersAbout('') > 0) {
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
      let stopFollowingOpinions: () => void = () => undefined;
      try {
        const { flowService } = flujo.part<typeof import('@/backend/services/flow')>('backend/services/flow');
        const folderAgent = newAgent('FolderHelper', {
          name: 'Reader',
          model: { id: 'played', name: 'played' },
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
        await fs.rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => undefined);
      }
    },
  },
  {
    what: 'starts an AI team in a meeting whose builder asks for tool approval and hands in a large report',
    state: 'no phantom sidebar chat appears, approval shows in the meeting, and participants read the team file',
    run: async () => {
      const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-meeting-team-'));
      const projectStore = () =>
        flujo.part<typeof import('@/backend/services/projects/projectStore')>('backend/services/projects/projectStore');
      const project = await projectStore().addProject(folder);
      try {
        const meetingChat = nextId('team-meeting');
        const plan: MeetingPlan = {
          participants: [
            { id: 'ada', name: 'Ada', flowId: 'agent' },
            { id: 'ben', name: 'Ben', modelId: 'played-two' },
          ],
          policy: { maxRounds: 1 },
        };
        flujo.ai.thinks = true;
        await flujo.api().sendMessage(meetingChat, {
          clientId: 'tm-1',
          text: 'Prepare our audit plan.',
          when: 'now',
          setup: {
            answerer: { kind: 'meeting', id: 'meeting', name: '' },
            apps: [],
            folder: { path: folder, name: path.basename(folder) },
            level: 'matters',
            meeting: plan,
          },
        });
        await answerAi('You are Ada', 'Ada wants an AI team to audit.');
        await answerAi('You are Ben', 'Ben agrees.');
        await roomEnds(meetingChat);

        // Start a team inside the meeting
        await flujo.api().startTeamInMeeting(meetingChat, 'Write audit.txt and hand in report.md');

        // 1. Must NOT leak an empty top-level phantom chat "meeting-<meetingChat>" into the sidebar chat list
        const topLevelIds = await flujo.api().chatIds({});
        expect(topLevelIds).toContain(meetingChat);
        expect(topLevelIds).not.toContain(`meeting-${meetingChat}`);

        const { encodeToolName } = flujo.part<typeof import('@/backend/execution/flow/handlers/toolNamespace')>(
          'backend/execution/flow/handlers/toolNamespace',
        );
        const writeFileTool = encodeToolName('filesystem', 'write_file');
        const bashRunTool = encodeToolName('bash', 'run');
        const reviewed = { mode: 'review-only', reason: 'Reviewer checks it.' };
        const bigReport = `# Audit Report\n${'R'.repeat(61_000)}\nTEAM_FINAL_FINDING_99\n`;

        // Lead claims goal and assigns part-1 to builder
        await answerAi('You lead this team.', [
          { name: 'factory_workflow', args: { action: 'claim', taskId: 'goal' } },
          {
            name: 'factory_assign',
            args: {
              taskId: 'part-1',
              assignee: 'builder',
              parentTask: 'goal',
              problem: 'Write audit.txt and report.md',
              acceptance: 'Both written.',
              verificationPolicy: reviewed,
            },
          },
        ]);
        await answerAi('part-1', 'Assigned part-1 to builder.');

        // Builder claims part-1, writes audit.txt in the meeting's folder, and runs a shell check -> level: 'matters' asks in meetingChat!
        await answerAi('You are builder', [
          { name: 'factory_workflow', args: { action: 'claim', taskId: 'part-1' } },
          { name: writeFileTool, args: { path: 'audit.txt', content: 'Audit written by team\n', mode: 'overwrite' } },
          { name: bashRunTool, args: { command: 'node -e "process.exit(0)"' } },
        ]);

        await wait(
          async () => (await flujo.api().needsYou()).matters.some(m => m.chat === meetingChat && m.kind === 'approval'),
          'builder tool approval to appear under meetingChat',
        ).catch(async error => {
          const allMatters = (await flujo.api().needsYou()).matters;
          throw new Error(`${error instanceof Error ? error.message : String(error)} [matters=${JSON.stringify(allMatters)}, open=${flujo.ai.thinkersAbout('')}]`);
        });
        const matter = (await flujo.api().needsYou()).matters.find(
          m => m.chat === meetingChat && m.kind === 'approval',
        )!;
        await flujo.api().answerMatter(matter.id, { action: 'approve' });

        await wait(
          async () => (await fs.readFile(path.join(folder, 'audit.txt'), 'utf8').catch(() => '')) === 'Audit written by team\n',
          'audit.txt to be written after approval',
        );

        await answerAi('audit.txt', [
          {
            name: 'factory_submit_workspace',
            args: {
              taskId: 'part-1',
              submissionId: 'sub-part-1',
              summary: 'Built report.md',
              files: [{ path: 'report.md', content: bigReport }],
            },
          },
        ]);
        await answerAi('sub-part-1', 'Handed in part-1.');

        // Reviewer accepts part-1
        await answerAi('You are reviewer', [
          { name: 'factory_review', args: { candidateId: 'sub-part-1', accepted: true, rationale: 'Solid.' } },
        ]);
        await answerAi('accepted', 'Accepted part-1.');

        // Lead integrates and hands in goal with the >60 KB report.md
        await answerAi('integrate', [
          {
            name: 'factory_submit_workspace',
            args: {
              taskId: 'goal',
              submissionId: 'sub-goal',
              summary: 'Audit complete.',
              files: [{ path: 'report.md', content: bigReport }],
            },
          },
        ]);
        await answerAi('sub-goal', 'Handed in goal.');

        // Reviewer accepts goal
        await answerAi('review goal', [
          { name: 'factory_review', args: { candidateId: 'sub-goal', accepted: true, rationale: 'Complete.' } },
        ]);
        await answerAi('Complete.', 'Approved goal.');

        // Wait for team completion message and saved fleet summary before restarting
        await wait(
          async () =>
            (await flujo.api().openChat(meetingChat, {})).messages.some(m =>
              String(m.content).includes('Audit complete.'),
            ),
          'team completion in meetingChat',
        );
        const ultrateamSvc = () =>
          flujo.part<typeof import('@/backend/services/ultrateam')>('backend/services/ultrateam');
        await wait(
          async () => (await ultrateamSvc().listMeetingUltrateams(meetingChat)).every(t => Boolean(t.fleetSummary)),
          'meeting team fleetSummary saved',
        );

        // 2. The meeting's own Files panel lists report.md and downloads its full content
        const completionMsg = (await flujo.api().openChat(meetingChat, {})).messages.find(m =>
          String(m.content).includes('Audit complete.'),
        )!;
        expect(String(completionMsg.content)).toContain(`flujo://run/${meetingChat}/`);
        const meetingFiles = await chatService.getRunResources(meetingChat);
        const reportFile = meetingFiles.find(r => r.name?.startsWith('report.md'))!;
        expect(reportFile).toBeDefined();
        const downloaded = await (await fetch(chatService.runResourceUrl(meetingChat, reportFile.id))).text();
        expect(downloaded).toContain('TEAM_FINAL_FINDING_99');

        // 3. Open the meeting on the page, change setup to level: 'never', and let Ada read the team's handed-in file
        page.openChat(meetingChat);
        await wait(() => page.getState().chats.get(meetingChat)?.setup !== undefined, 'meetingChat to open on page');
        await page.changeSetup(meetingChat, {
          answerer: { kind: 'meeting', id: 'meeting', name: '' },
          apps: [],
          folder: { path: folder, name: path.basename(folder) },
          level: 'never',
          meeting: plan,
        });
        await page.goOnWithMeeting(meetingChat, 1);
        await wait(() => flujo.ai.isThinkingAbout('Audit complete.'), 'Ada prompt with team completion');
        const teamReportUri = lastUriFor('Audit complete.');
        await answerAi('You are Ada', [
          { name: 'read_resource', args: { uri: teamReportUri, search_text: 'TEAM_FINAL_FINDING_99' } },
        ]);
        await wait(
          () => flujo.ai.isThinkingAbout('Literal, case-sensitive matches'),
          'Ada reading team report via read_resource',
        );
        expect([...flujo.ai.told].at(-1)).toContain('TEAM_FINAL_FINDING_99');
        expect([...flujo.ai.told].at(-1)).not.toContain('Only stored text');
        await answerAi('Literal, case-sensitive matches', 'Ada verified TEAM_FINAL_FINDING_99.');
        await answerAi('You are Ben', 'Ben concurs.');
        await roomEnds(meetingChat);

        await restartFlujo();
        expect((await chatService.getRunResources(meetingChat)).some(r => r.name === 'report.md')).toBe(true);
        expect(await saidIn(meetingChat)).toContain('Ada: Ada verified TEAM_FINAL_FINDING_99.');
      } finally {
        flujo.ai.thinks = false;
        flujo.ai.finishAll();
        await projectStore().removeProject(project).catch(() => undefined);
        await fs.rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => undefined);
      }
    },
  },
  {
    what: 'restarts while a team member waits for the person to approve a command',
    state: 'the approval survives the restart, runs once approved, and the team finishes its job',
    run: async () => {
      const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-team-restart-'));
      const projectStore = () =>
        flujo.part<typeof import('@/backend/services/projects/projectStore')>('backend/services/projects/projectStore');
      const project = await projectStore().addProject(folder);
      try {
        const { flowService } = flujo.part<typeof import('@/backend/services/flow')>('backend/services/flow');
        const toolAgent = newAgent('TeamHostAgent', {
          name: 'LeadHost',
          model: { id: 'played', name: 'played' },
          instructions: 'Coordinate work.',
          apps: [
            { server: 'bash', name: 'bash', tools: ['run'] },
            { server: 'filesystem', name: 'filesystem', tools: ['read_file', 'write_file'] },
          ],
        });
        await flowService.saveFlow(toolAgent);

        const teamChat = nextId('team-approval-restart');
        flujo.ai.thinks = false;
        await flujo.api().sendMessage(teamChat, {
          clientId: 'tr-1',
          text: 'Start working in this folder.',
          when: 'now',
          setup: {
            answerer: { kind: 'agent', id: toolAgent.id, name: toolAgent.name },
            apps: [],
            folder: { path: folder, name: path.basename(folder) },
            level: 'matters',
          },
        });
        await flujo.rest();

        flujo.ai.thinks = true;
        const startRes = await fetch('/api/ultrateam', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            conversationId: teamChat,
            goal: 'Run verification script and deliver summary',
            members: [
              { name: 'planner', role: 'lead' },
              { name: 'builder', role: 'builder' },
              { name: 'reviewer', role: 'reviewer' },
            ],
          }),
        });
        expect(startRes.status).toBe(201);
        const { teamId } = (await startRes.json()) as { teamId: string };

        const { encodeToolName } = flujo.part<typeof import('@/backend/execution/flow/handlers/toolNamespace')>(
          'backend/execution/flow/handlers/toolNamespace',
        );
        const bashRunTool = encodeToolName('bash', 'run');
        const reviewed = { mode: 'review-only', reason: 'Reviewer checks it.' };

        await answerAi('You lead this team.', [
          { name: 'factory_workflow', args: { action: 'claim', taskId: 'goal' } },
          {
            name: 'factory_assign',
            args: {
              taskId: 'part-1',
              assignee: 'builder',
              parentTask: 'goal',
              problem: 'Run script',
              acceptance: 'Script ran.',
              verificationPolicy: reviewed,
            },
          },
        ]);
        await answerAi('part-1', 'Assigned part-1.');

        const outFile = path.join(folder, 'approved-after-restart.txt').replaceAll('\\', '/');
        await answerAi('You are builder', [
          { name: 'factory_workflow', args: { action: 'claim', taskId: 'part-1' } },
          {
            name: bashRunTool,
            args: { command: `node -e "require('node:fs').writeFileSync('${outFile}', 'APPROVED_OK')"` },
          },
        ]);

        await wait(
          async () =>
            (await flujo.api().needsYou()).matters.some(
              m => m.chat === teamChat && m.kind === 'approval' && Boolean(m.helper),
            ),
          'builder approval matter before restart',
        );
        const beforeMatter = (await flujo.api().needsYou()).matters.find(
          m => m.chat === teamChat && m.kind === 'approval' && Boolean(m.helper),
        )!;
        const builderConvId = beforeMatter.helper!;
        expect(builderConvId).toBeTruthy();

        await wait(async () => {
          const raw = await fs.readFile(flujo.inDb('conversations', `${builderConvId}.json`), 'utf8').catch(() => '{}');
          const parsed = JSON.parse(raw) as { pendingInputs?: unknown[]; pendingToolCalls?: unknown[] };
          return (parsed.pendingInputs?.length ?? 0) + (parsed.pendingToolCalls?.length ?? 0) > 0;
        }, 'builder pending approval saved on disk');

        // Restart FLUJO while the team member is waiting for the person!
        await restartFlujo();
        flujo.ai.thinks = true;

        // The approval MUST still be waiting for the person — not wiped out or failed by sweepUltrateams!
        const afterMatters = (await flujo.api().needsYou()).matters.filter(m => m.chat === teamChat);
        expect(afterMatters.some(m => m.kind === 'approval')).toBe(true);
        const { team: teamAfterRestart } = await readTeam(teamId);
        expect(teamAfterRestart.members.find(m => m.name === 'builder')?.state).not.toBe('failed');

        const afterMatter = afterMatters.find(m => m.kind === 'approval')!;
        await flujo.api().answerMatter(afterMatter.id, { action: 'approve' });

        await wait(
          async () => (await fs.readFile(outFile, 'utf8').catch(() => '')) === 'APPROVED_OK',
          'approved command to write approved-after-restart.txt after restart',
        );

        await answerAi('You are builder', [
          {
            name: 'factory_submit_workspace',
            args: {
              taskId: 'part-1',
              submissionId: 'sub-part-1',
              summary: 'Script ran cleanly',
              files: [{ path: 'result.txt', content: 'APPROVED_OK' }],
            },
          },
        ]);
        await answerAi('sub-part-1', 'Submitted part-1.');

        await answerAi('You are reviewer', [
          { name: 'factory_review', args: { candidateId: 'sub-part-1', accepted: true, rationale: 'Verified.' } },
        ]);
        await answerAi('accepted', 'Accepted part-1.');

        await answerAi('integrate', [
          { name: 'factory_workflow', args: { action: 'claim', taskId: 'goal' } },
          {
            name: 'factory_submit_workspace',
            args: {
              taskId: 'goal',
              submissionId: 'sub-goal',
              summary: 'All checks ran after restart.',
              files: [{ path: 'result.txt', content: 'APPROVED_OK' }],
            },
          },
        ]);
        await wait(() => flujo.ai.isThinkingAbout('sub-goal'), 'planner turn after submitting goal');
        expect([...flujo.ai.told].at(-1)).not.toContain('"isError":true');
        await answerAi('sub-goal', 'Submitted goal.');

        await answerAi('review goal', [
          { name: 'factory_review', args: { candidateId: 'sub-goal', accepted: true, rationale: 'Done.' } },
        ]);
        await answerAi('Done.', 'Goal accepted.');

        flujo.ai.thinks = false;
        flujo.ai.finishAll();
        const ultrateamSvc = () =>
          flujo.part<typeof import('@/backend/services/ultrateam')>('backend/services/ultrateam');
        await wait(
          async () => Boolean((await ultrateamSvc().loadUltrateam(teamId))?.fleetSummary),
          'team to finish and save fleetSummary after restart',
        );
        await flujo.rest();
      } finally {
        flujo.ai.thinks = false;
        flujo.ai.finishAll();
        await projectStore().removeProject(project).catch(() => undefined);
        await fs.rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => undefined);
      }
    },
  },
  {
    what: 'handles deleted, failing, silent, leaving, and question-asking seats in meetings and excluded messages in second opinions',
    state: 'one seat asks the person a question across restart, one seat fails while collect-all lets others finish, one leaves, one stays silent, and second opinion omits disabled messages',
    run: async () => {
      const flowService = () => flujo.part<typeof import('@/backend/services/flow')>('backend/services/flow').flowService;
      const tempSeatAgent = newAgent('Ephemeral Seat', {
        name: 'Reply',
        model: { id: 'played', name: 'played' },
        instructions: 'You are Ephemeral Seat.',
        apps: [],
      });
      const askingAgent = newAgent('Question Seat Agent', {
        name: 'Ask',
        model: { id: 'played', name: 'played' },
        instructions: 'You are Asker.',
        apps: [],
      });
      const askNode = askingAgent.nodes.find(n => n.type === 'process');
      if (askNode?.data?.properties) askNode.data.properties.allowQuestion = true;
      await flowService().saveFlow(tempSeatAgent);
      await flowService().saveFlow(askingAgent);

      try {
        const askRoom = nextId('question-room');
        flujo.ai.thinks = true;
        await flujo.api().sendMessage(askRoom, {
          clientId: 'qr-1',
          text: 'Pick our deployment window.',
          when: 'now',
          setup: {
            answerer: { kind: 'meeting', id: 'meeting', name: '' },
            apps: [],
            level: 'never',
            meeting: {
              participants: [
                { id: 'asker', name: 'Asker', flowId: askingAgent.id },
                { id: 'quiet', name: 'Quiet', flowId: 'agent' },
                { id: 'leaver', name: 'Leaver', flowId: 'agent' },
              ],
              policy: { maxRounds: 1 },
            },
          },
        });

        await answerAi('You are Quiet', [{ name: 'meeting_control', args: { action: 'silent' } }]);
        await answerAi('You are Leaver', [{ name: 'meeting_control', args: { action: 'leave', reason: 'Off shift' } }]);
        await answerAi('You are Leaver', 'Heading out.');
        await answerAi('You are Asker', [
          {
            name: 'question',
            args: {
              questions: [{ prompt: 'Which window should we use?', options: ['Friday night', 'Monday morning'] }],
            },
          },
        ]);

        await wait(
          async () =>
            (await flujo.api().needsYou()).matters.some(
              m => m.chat === askRoom && m.kind === 'question' && Boolean(m.helper),
            ),
          'meeting participant question to appear under askRoom in needsYou',
        );
        const beforeQuestion = (await flujo.api().needsYou()).matters.find(
          m => m.chat === askRoom && m.kind === 'question' && Boolean(m.helper),
        )!;
        const askerConvId = beforeQuestion.helper!;
        expect(askerConvId).toBeTruthy();
        await wait(async () => {
          const raw = await fs.readFile(flujo.inDb('conversations', `${askerConvId}.json`), 'utf8').catch(() => '{}');
          const parsed = JSON.parse(raw) as { pendingInputs?: unknown[] };
          return (parsed.pendingInputs?.length ?? 0) > 0;
        }, 'meeting participant pending question saved on disk');

        await restartFlujo();
        flujo.ai.thinks = true;

        const qMatter = (await flujo.api().needsYou()).matters.find(m => m.chat === askRoom && m.kind === 'question');
        expect(qMatter).toBeDefined();
        await flujo.api().answerMatter(qMatter!.id, { action: 'answer', answers: [['Friday night']] });
        await answerAi('Friday night', 'Deploying Friday night.');
        flujo.ai.thinks = false;
        flujo.ai.finishAll();
        await roomEnds(askRoom);

        expect(await saidIn(askRoom)).toContain('Asker: Deploying Friday night.');
        expect((await flujo.api().meeting(askRoom)).participants.find(p => p.id === 'leaver')?.status).toBe('left');

        const failRoom = nextId('fail-room');
        await flujo.api().sendMessage(failRoom, {
          clientId: 'fr-1',
          text: 'Check resilience when seats fail.',
          when: 'now',
          setup: {
            answerer: { kind: 'meeting', id: 'meeting', name: '' },
            apps: [],
            level: 'never',
            meeting: {
              participants: [
                { id: 'gone', name: 'GoneAgent', flowId: tempSeatAgent.id },
                { id: 'steady', name: 'Steady', modelId: 'played-two' },
              ],
              policy: { maxRounds: 1, errorStrategy: 'collect-all' },
            },
          },
        });
        await roomEnds(failRoom);
        await flowService().deleteFlow(tempSeatAgent.id);
        flujo.ai.refusesWith = 'Upstream model temporarily unavailable';
        await page.goOnWithMeeting(failRoom, 1);
        await roomEnds(failRoom);
        flujo.ai.refusesWith = undefined;
        await flujo.rest();
        const failRecord = await flujo.api().meeting(failRoom);
        expect(
          failRecord.status === 'error' || failRecord.participants.some(p => p.status === 'error' || Boolean(p.error)),
        ).toBe(true);

        const chatWithSecret = nextId('opinion-exclude');
        await flujo.api().sendMessage(chatWithSecret, {
          clientId: 'op-1',
          text: 'Public architecture question.',
          when: 'now',
          setup: realSetup,
        });
        await flujo.rest();
        await flujo.api().sendMessage(chatWithSecret, {
          clientId: 'op-secret',
          text: 'EXCLUDED_DRAFT_NOTE_777',
          when: 'now',
        });
        await flujo.rest();

        page.openChat(chatWithSecret);
        await wait(
          () =>
            Boolean(
              page
                .getState()
                .chats.get(chatWithSecret)
                ?.pages.some(p => p.messages.some(m => String(m.content).includes('EXCLUDED_DRAFT_NOTE_777'))),
            ),
          'page loads messages for leaveOut',
        );
        const allMsgs = (await flujo.api().openChat(chatWithSecret, {})).messages;
        const excludedMsg = allMsgs.find(m => String(m.content).includes('EXCLUDED_DRAFT_NOTE_777'))!;
        const latestMsg = allMsgs.at(-1)!;
        await page.leaveOut(chatWithSecret, excludedMsg.id, true);

        const stopFollow = page.followWork(chatWithSecret, 'opinions');
        flujo.ai.thinks = true;
        const toldBefore = flujo.ai.told.length;
        await page.askAnotherAi(chatWithSecret, latestMsg.id, { question: 'Review the architecture.' });
        await wait(() => flujo.ai.told.length > toldBefore, 'auto-picked second opinion prompt sent');
        const consultPrompt = flujo.ai.told.at(-1)!;
        expect(consultPrompt).toContain('Public architecture question.');
        expect(consultPrompt).not.toContain('EXCLUDED_DRAFT_NOTE_777');

        await wait(
          () => Boolean(page.getState().work.get(chatWithSecret)?.opinions?.length),
          'second opinion shown on page',
        );
        const opinionId = page.getState().work.get(chatWithSecret)!.opinions![0]!.id;
        await flujo.ai.goOn('Review the architecture.', 'Auto-picked reviewer says ship it.');
        flujo.ai.thinks = false;
        await wait(
          () => page.getState().work.get(chatWithSecret)?.opinions?.[0]?.state === 'answered',
          'second opinion answered',
        );
        await page.actOnSecondOpinion(chatWithSecret, opinionId, 'put-away');
        await wait(
          () => (page.getState().work.get(chatWithSecret)?.opinions ?? []).length === 0,
          'second opinion put away on page',
        );
        stopFollow();
      } finally {
        flujo.ai.thinks = false;
        flujo.ai.refusesWith = undefined;
        flujo.ai.finishAll();
        await flowService().deleteFlow(tempSeatAgent.id).catch(() => undefined);
        await flowService().deleteFlow(askingAgent.id).catch(() => undefined);
      }
    },
  },
  {
    what: 'runs five-seat and ten-seat meetings with moderator bookends, interventions, directed questions, votes, breakouts, continuation as a chat, and a follow-up meeting',
    state: 'five mixed seats (two AIs, saved agent, agent with memory, moderator), live stop/go-on/setup edits, branch to single-AI chat, and ten-seat follow-up across restart',
    run: async () => {
      const flowService = () => flujo.part<typeof import('@/backend/services/flow')>('backend/services/flow').flowService;
      const analyst = newAgent('Custom Analyst', {
        name: 'Analyze',
        model: { id: 'played', name: 'played' },
        instructions: 'You are Custom Analyst checking latency.',
        apps: [],
      });
      await flowService().saveFlow(analyst);
      const ora = await createMemoryAgent('Ora', 'Quarterly budget ceiling is 50k.');

      try {
        const fiveChat = nextId('five-room');
        const fivePlan: MeetingPlan = {
          participants: [
            { id: 'chair', name: 'Chair', modelId: 'played', role: 'moderator' },
            { id: 'sec', name: 'SecondAI', modelId: 'played-two' },
            { id: 'ana', name: 'Analyst', flowId: analyst.id },
            { id: 'ora', name: 'Ora', personaId: ora.id },
            { id: 'rev', name: 'Reviewer', flowId: 'agent' },
          ],
          moderatorParticipantId: 'chair',
          policy: { maxRounds: 1, moderatorMode: 'bookends' },
        };
        const fiveSetup: ChatSetup = {
          answerer: { kind: 'meeting', id: 'meeting', name: '' },
          apps: [],
          level: 'never',
          meeting: fivePlan,
        };

        flujo.ai.thinks = false;
        await flujo.api().sendMessage(fiveChat, {
          clientId: 'five-1',
          text: 'Decide our Friday launch plan.',
          when: 'now',
          setup: fiveSetup,
        });
        await roomEnds(fiveChat);
        await personasAtRest();

        const fiveRecord = await flujo.api().meeting(fiveChat);
        expect(fiveRecord.participants.map(p => p.name)).toEqual(['Chair', 'SecondAI', 'Analyst', 'Ora', 'Reviewer']);
        expect((await saidIn(fiveChat)).length).toBeGreaterThanOrEqual(5);
        expect(flujo.ai.told.some(t => t.includes('Quarterly budget ceiling is 50k.'))).toBe(true);

        page.openChat(fiveChat);
        await wait(() => page.getState().chats.get(fiveChat)?.setup !== undefined, 'page opens five-seat meeting');

        await page.noteInMeeting(fiveChat, 'Keep migration window under 15 minutes.');
        expect((await flujo.api().notesOfMeeting(fiveChat)).map(n => n.content)).toContain(
          'Keep migration window under 15 minutes.',
        );

        const editedPlan: MeetingPlan = {
          ...fivePlan,
          participants: [
            ...fivePlan.participants.filter(p => p.id !== 'rev'),
            { id: 'aud', name: 'Auditor', modelId: 'played' },
          ],
        };
        await page.changeSetup(fiveChat, { ...fiveSetup, meeting: editedPlan });

        flujo.ai.thinks = true;
        await flujo.api().sendMessage(fiveChat, {
          clientId: 'five-direct',
          text: 'SecondAI, confirm rollback timing.',
          when: 'now',
          to: { id: 'sec', name: 'SecondAI' },
        });
        await wait(() => flujo.ai.thinkersAbout('') > 0, 'meeting round starts for directed message');
        await wait(() => page.getState().chats.get(fiveChat)?.run !== undefined, 'page sees running meeting');
        await page.askMeeting(fiveChat, { motion: { kind: 'followup', proposal: 'Hold 10-seat sign-off' } });
        await page.askMeeting(fiveChat, {
          group: { participantIds: ['chair', 'sec'], topic: 'Rollback checklist', maxRounds: 1 },
        });
        await page.stopChat(fiveChat);
        await roomEnds(fiveChat);
        flujo.ai.forgetOpen();
        flujo.ai.thinks = false;
        await page.goOnWithMeeting(fiveChat, 1);
        await roomEnds(fiveChat);
        await personasAtRest();

        const updatedRecord = await flujo.api().meeting(fiveChat);
        expect(updatedRecord.participants.some(p => p.name === 'Auditor')).toBe(true);
        expect(updatedRecord.motions.some(m => m.proposal === 'Hold 10-seat sign-off')).toBe(true);

        const fiveMessages = (await flujo.api().openChat(fiveChat, { limit: 100 })).messages;
        const lastMsg = fiveMessages.at(-1)!;
        const continuedChat = await page.branchChat(fiveChat, lastMsg.id, {
          answerer: { kind: 'ai', id: 'played', name: 'Played' },
        });
        await wait(
          async () => (await flujo.api().openChat(continuedChat, {})).setup?.answerer.kind === 'ai',
          'branched chat switches setup from meeting to chosen AI',
        );
        flujo.ai.thinks = true;
        await flujo.api().sendMessage(continuedChat, {
          clientId: 'cont-1',
          text: 'Write the one-line launch memo from our meeting.',
          when: 'now',
        });
        await answerAi('Decide our Friday launch plan.', 'Launch memo: Friday with 15m rollback.');
        flujo.ai.thinks = false;
        await roomEnds(continuedChat);

        const tenChat = nextId('ten-room');
        const tenSeats = Array.from({ length: 10 }, (_, idx) => ({
          id: `s${idx + 1}`,
          name: `Seat${idx + 1}`,
          modelId: idx % 2 === 0 ? 'played' : 'played-two',
        }));
        await flujo.api().sendMessage(tenChat, {
          clientId: 'ten-1',
          text: 'Ten-seat sign-off on launch memo.',
          when: 'now',
          setup: {
            answerer: { kind: 'meeting', id: 'meeting', name: '' },
            apps: [],
            level: 'never',
            meeting: { participants: tenSeats, parentMeetingId: fiveChat, policy: { maxRounds: 1 } },
          },
        });
        await roomEnds(tenChat);
        expect(await saidIn(tenChat)).toHaveLength(10);
        expect((await flujo.api().meeting(tenChat)).parentMeetingId).toBe(fiveChat);

        await restartFlujo();
        expect(await saidIn(tenChat)).toHaveLength(10);
        const contTalk = (await flujo.api().openChat(continuedChat, {})).messages.map(m => String(m.content)).join('\n');
        expect(contTalk).toContain('Launch memo: Friday with 15m rollback.');
      } finally {
        flujo.ai.thinks = false;
        flujo.ai.finishAll();
        await personasAtRest();
        await flowService().deleteFlow(analyst.id).catch(() => undefined);
      }
    },
  },
  {
    what: 'steers an AI team by adding and changing tasks, adding and retiring builders, messaging the lead, undoing stop, changing a finished task, and restoring a deleted team chat',
    state: 'live PATCH /api/ultrateam/:id mutations, page undo of stop, follow-up task madeFrom finished task, and chat delete/restore across restart',
    run: async () => {
      const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-team-steer-'));
      const projectStore = () =>
        flujo.part<typeof import('@/backend/services/projects/projectStore')>('backend/services/projects/projectStore');
      const project = await projectStore().addProject(folder);
      let stopFollow: () => void = () => undefined;

      try {
        const teamChat = nextId('steer-team-chat');
        await flujo.api().sendMessage(teamChat, {
          clientId: 'st-1',
          text: 'Prepare health endpoints.',
          when: 'now',
          setup: {
            ...realSetup,
            folder: { path: folder, name: path.basename(folder) },
          },
        });
        await roomEnds(teamChat);

        page.openChat(teamChat);
        stopFollow = page.followWork(teamChat, 'teams');
        flujo.ai.thinks = true;

        const startRes = await fetch('/api/ultrateam', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            conversationId: teamChat,
            goal: 'Build health and readiness endpoints',
            title: 'Health Team',
            members: [
              { name: 'planner', role: 'lead' },
              { name: 'builder', role: 'builder' },
              { name: 'reviewer', role: 'reviewer' },
            ],
          }),
        });
        const startBody = (await startRes.json()) as { teamId: string; error?: string };
        expect({ status: startRes.status, error: startBody.error }).toEqual({ status: 201, error: undefined });
        const { teamId } = startBody;

        await wait(
          () => Boolean(page.getState().work.get(teamChat)?.teams?.some(t => t.teamId === teamId)),
          'page shows running team card',
        );

        await actOnTeam(teamId, { action: 'add-member', member: { name: 'helper', role: 'builder', model: 'played' } });
        const afterAdd = (await readTeam(teamId)).team;
        expect(afterAdd.members.some(m => m.name === 'helper')).toBe(true);
        await actOnTeam(teamId, { action: 'retire-member', name: 'helper' });
        expect((await readTeam(teamId)).team.members.find(m => m.name === 'helper')?.state).toBe('retired');

        await actOnTeam(teamId, { action: 'message', text: 'Include uptime seconds in /readyz.' });
        const addedTaskRes = await actOnTeam(teamId, {
          action: 'add-task',
          name: 'builder',
          text: 'Write readyz.ts initial handler',
        });
        const userTask = addedTaskRes.team.tasks.find(t => t.taskId !== 'goal')!;
        expect(userTask).toBeDefined();

        await actOnTeam(teamId, {
          action: 'change-task',
          taskId: userTask.taskId,
          text: 'Write readyz.ts with uptime field',
        });
        expect((await readTeam(teamId)).team.tasks.find(t => t.taskId === userTask.taskId)?.problem).toContain(
          'uptime field',
        );

        await page.actOnTeam(teamChat, teamId, { action: 'pause' });
        expect((await readTeam(teamId)).team.status).toBe('paused');
        await page.actOnTeam(teamChat, teamId, { action: 'stop' });
        expect((await readTeam(teamId)).team.status).toBe('stopped');
        const [undoId] = [...page.getState().undos.keys()];
        expect(undoId).toBeDefined();
        await page.undo(undoId!);
        expect((await readTeam(teamId)).team.status).toBe('paused');

        await page.actOnTeam(teamChat, teamId, { action: 'resume' });
        expect((await readTeam(teamId)).team.status).toBe('working');

        await wait(
          () => flujo.ai.isThinkingAbout('You are builder') && flujo.ai.isThinkingAbout('You lead this team.'),
          'lead and builder turns active after resume',
        );
        await answerAi('You lead this team.', [
          { name: 'factory_inbox', args: {} },
          { name: 'factory_workflow', args: { action: 'claim', taskId: 'goal' } },
        ]);
        await answerAi('You lead this team.', 'Waiting for builder.');

        await answerAi('You are builder', [
          { name: 'factory_inbox', args: {} },
          { name: 'factory_workflow', args: { action: 'claim', taskId: userTask.taskId } },
        ]);
        await answerAi('You are builder', [
          {
            name: 'factory_submit_workspace',
            args: {
              taskId: userTask.taskId,
              submissionId: 'sub-user-1',
              summary: 'Built readyz.ts v1',
              files: [{ path: 'readyz.ts', content: 'export const ready = { uptime: 42 };\n' }],
            },
          },
        ]);
        await answerAi('sub-user-1', 'Submitted v1.');

        await answerAi(`review ${userTask.taskId}`, [
          { name: 'factory_review', args: { candidateId: 'sub-user-1', accepted: true, rationale: 'LGTM v1.' } },
        ]);
        await answerAi('LGTM v1.', 'Accepted v1.');

        const followUpChange = await actOnTeam(teamId, {
          action: 'change-task',
          taskId: userTask.taskId,
          text: 'Add version tag to readyz.ts',
        });
        expect(followUpChange.task).toBeTruthy();
        expect(followUpChange.task).not.toBe(userTask.taskId);
        const followUpTaskId = followUpChange.task!;
        expect(followUpChange.team.tasks.find(t => t.taskId === followUpTaskId)?.madeFrom).toBe(userTask.taskId);

        await answerAi('You lead this team.', [{ name: 'factory_inbox', args: {} }]);
        await answerAi('You lead this team.', 'Waiting for follow-up task.');

        await answerAi('You are builder', [
          { name: 'factory_inbox', args: {} },
          { name: 'factory_workflow', args: { action: 'claim', taskId: followUpTaskId } },
        ]);
        await answerAi(followUpTaskId, [
          {
            name: 'factory_submit_workspace',
            args: {
              taskId: followUpTaskId,
              submissionId: 'sub-user-2',
              summary: 'Added version tag',
              files: [{ path: 'readyz.ts', content: 'export const ready = { uptime: 42, version: 2 };\n' }],
            },
          },
        ]);
        await answerAi('sub-user-2', 'Submitted v2.');

        await answerAi(`review ${followUpTaskId}`, [
          { name: 'factory_review', args: { candidateId: 'sub-user-2', accepted: true, rationale: 'LGTM v2.' } },
        ]);
        await answerAi('LGTM v2.', 'Accepted v2.');

        await answerAi('You lead this team.', [
          { name: 'factory_inbox', args: {} },
          {
            name: 'factory_submit_workspace',
            args: {
              taskId: 'goal',
              submissionId: 'sub-goal-final',
              summary: 'Health endpoints ready v2.',
              files: [{ path: 'readyz.ts', content: 'export const ready = { uptime: 42, version: 2 };\n' }],
            },
          },
        ]);
        await answerAi('sub-goal-final', 'Handed in goal.');

        await answerAi('review goal', [
          { name: 'factory_review', args: { candidateId: 'sub-goal-final', accepted: true, rationale: 'Ship it.' } },
        ]);
        await answerAi('Ship it.', 'Goal approved.');

        flujo.ai.thinks = false;
        flujo.ai.finishAll();
        await wait(async () => (await readTeam(teamId)).team.status === 'finished', 'steered team to finish');
        await flujo.rest();

        const inspected = await readTask(teamId, 'goal', {}, 'readyz.ts');
        expect(inspected?.handIn?.files.find(f => f.path === 'readyz.ts')?.text).toBe(
          'export const ready = { uptime: 42, version: 2 };\n',
        );

        stopFollow();
        stopFollow = () => undefined;
        await page.deleteChats([teamChat]);
        expect(await flujo.api().chatIds({})).not.toContain(teamChat);
        await page.restoreChats([teamChat]);
        expect(await flujo.api().chatIds({})).toContain(teamChat);

        await restartFlujo();
        expect((await readTeam(teamId)).team.status).toBe('finished');
        const afterRestartFile = await readTask(teamId, 'goal', {}, 'readyz.ts');
        expect(afterRestartFile?.handIn?.files.find(f => f.path === 'readyz.ts')?.text).toBe(
          'export const ready = { uptime: 42, version: 2 };\n',
        );
      } finally {
        stopFollow();
        flujo.ai.thinks = false;
        flujo.ai.finishAll();
        await projectStore().removeProject(project).catch(() => undefined);
        await fs.rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => undefined);
      }
    },
  },
];

describe('everyday work in meetings, second opinions and AI teams', () => {
  it.each(rows)('$what ($state)', async ({ run }) => {
    await run();
  });
});