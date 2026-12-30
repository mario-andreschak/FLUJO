/** What a chat says when its agent with memory works elsewhere for longer than two seconds. */
import { performance } from 'node:perf_hooks';
import type { MatterAnswer } from '@/shared/types/chatPage';
import type { PlannedExecution } from '@/shared/types/plannedExecution';
import { chatWithJim } from '../helpers/chatWithJim';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(120_000);

const YES = { action: 'answer', answers: [['Yes']] } as const satisfies MatterAnswer;
const jim = chatWithJim();

let tests = 0;

const open = (chat: string) => jim.flujo.api().openChat(chat, {});
const matters = async (chat: string) => (await jim.flujo.api().needsYou()).matters.filter(matter => matter.chat === chat);
const answered = (chat: string) => `\\"Go on with ${chat}?\\" = \\"Yes\\"`;

async function asksIn(chat: string): Promise<void> {
  await jim.send(chat, {}, chat);
  await jim.flujo.ai.goOn(`${chat} for Jim`, [{ name: 'question', args: { questions: [{ prompt: `Go on with ${chat}?`, options: ['Yes'] }] } }]);
  await waitUntil(async () => (await matters(chat)).length === 1, { waitingFor: `the question in ${chat}` });
}

async function answer(chat: string): Promise<void> {
  const [{ id }] = await matters(chat);
  await jim.flujo.api().answerMatter(id, YES);
}

beforeEach(async () => {
  tests += 1;
  jim.chat = `busy-here-${tests}`;
  jim.setup = await jim.newJim(`busy-jim-${tests}`, { coreFlowRef: 'agent', autonomyLevel: 'locked' });
  jim.flujo.ai.thinks = true;
});

it('says after two seconds that he is busy elsewhere, and neither when turned off nor for a quiet automation, and clears it as soon as he begins', async () => {
  const elsewhere = `busy-elsewhere-${tests}`;
  const resting = await jim.newJim(`resting-jim-${tests}`, { autonomyLevel: 'locked' });
  const restingChat = `resting-chat-${tests}`;
  const setResting = (lifecycleState: 'disabled' | 'idle') => fetch(`/v1/personas/${resting.answerer.id}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ lifecycleState }),
  });
  expect((await setResting('disabled')).status).toBe(200);
  try {
    await jim.flujo.api().sendMessage(restingChat, { clientId: 'off', text: 'off for resting Jim', when: 'after', setup: resting });
    await waitUntil(async () => (await jim.dispatcher().listPersonaFlowDispatches(resting.answerer.id))
      .some(({ state, flowInput }) => state === 'queued' && flowInput?.conversationId === restingChat),
    { waitingFor: 'the message in the resting inbox' });

    await jim.send(elsewhere, {}, elsewhere);
    await jim.isThinkingAbout(`${elsewhere} for Jim`);

    const scheduler = jim.flujo.part<typeof import('@/backend/services/scheduler')>('backend/services/scheduler').getSchedulerService();
    const { execution } = await scheduler.create({
      name: `Quiet-${tests}`, enabled: true, personaId: jim.setup.answerer.id, flowId: 'agent',
      prompt: `quiet work ${tests}`, tell: 'never', trigger: { type: 'schedule', cron: '0 9 1 1 *' },
    } as Parameters<typeof scheduler.create>[0]);
    const quietRun = scheduler.fire(execution as PlannedExecution, { kind: 'schedule', summary: 'Quiet time' });
    await waitUntil(async () => (await jim.dispatcher().listPersonaFlowDispatches(jim.setup.answerer.id))
      .some(({ state, admission }) => state === 'queued' && admission.kind === 'scheduled'),
    { waitingFor: 'the quiet automation in his inbox' });

    const sentAt = performance.now();
    await jim.send('waits');
    await jim.isInHisInbox();
    if (performance.now() - sentAt < 1_500) {
      expect((await jim.open()).run).toBeUndefined();
    }

    await waitUntil(async () => (await jim.open()).run?.waitsFor === 'busy', {
      timeoutMs: 10_000,
      waitingFor: 'the chat to say that Jim is busy elsewhere',
    });
    expect((await jim.open()).run).toMatchObject({ waitsFor: 'busy', agent: 'Jim' });
    expect((await open(restingChat)).run).toBeUndefined();
    const quietDispatch = (await jim.dispatcher().listPersonaFlowDispatches(jim.setup.answerer.id))
      .find(({ admission }) => admission.kind === 'scheduled')!;
    const { chatRunOf } = jim.flujo.part<typeof import('@/backend/execution/flow/chatWork')>('backend/execution/flow/chatWork');
    expect(chatRunOf(quietDispatch.flowInput!.conversationId!)).toBeUndefined();

    await jim.flujo.ai.goOn(`${elsewhere} for Jim`);
    await jim.flujo.ai.goOn(`quiet work ${tests}`);
    await quietRun;
    await jim.isThinkingAbout('waits for Jim');
    expect((await jim.open()).run).toBeDefined();
    expect((await jim.open()).run).not.toHaveProperty('waitsFor');
    expect((await jim.open()).run).not.toHaveProperty('agent');
  } finally {
    await setResting('idle');
  }
});

it('clears the busy wait after taking the message back and after Stop, while he works on elsewhere', async () => {
  const elsewhere = `busy-stop-elsewhere-${tests}`;
  await jim.send(elsewhere, {}, elsewhere);
  await jim.isThinkingAbout(`${elsewhere} for Jim`);

  await jim.send('first');
  await waitUntil(async () => (await jim.open()).run?.waitsFor === 'busy', {
    timeoutMs: 10_000,
    waitingFor: 'the chat to say that Jim is busy for first',
  });
  await jim.flujo.api().deleteMessage(jim.chat, 'first');
  expect((await jim.open()).run).toBeUndefined();

  await jim.send('second');
  await waitUntil(async () => (await jim.open()).run?.waitsFor === 'busy', {
    timeoutMs: 10_000,
    waitingFor: 'the chat to say that Jim is busy for second',
  });
  await jim.flujo.api().stopChat(jim.chat, { messages: [] });
  expect((await jim.open()).run).toBeUndefined();
  expect(await jim.waiting()).toEqual(['second waiting']);
  expect(jim.flujo.ai.isThinkingAbout(`${elsewhere} for Jim`)).toBe(true);
});

it('says the same when an answered question waits for him, until he begins or Stop ends it', async () => {
  const asking = `busy-asking-${tests}`;
  const stoppedAsking = `busy-stopped-asking-${tests}`;
  const elsewhere = `busy-question-elsewhere-${tests}`;
  await asksIn(asking);
  await asksIn(stoppedAsking);

  await jim.send(elsewhere, {}, elsewhere);
  await jim.isThinkingAbout(`${elsewhere} for Jim`);

  await answer(asking);
  await answer(stoppedAsking);
  await waitUntil(
    async () => (await open(asking)).run?.waitsFor === 'busy' && (await open(stoppedAsking)).run?.waitsFor === 'busy',
    { timeoutMs: 10_000, waitingFor: 'both answered chats to say that Jim is busy elsewhere' },
  );
  expect((await open(asking)).run).toMatchObject({ waitsFor: 'busy', agent: 'Jim' });
  expect((await open(stoppedAsking)).run).toMatchObject({ waitsFor: 'busy', agent: 'Jim' });

  await jim.flujo.api().stopChat(stoppedAsking, { messages: [] });
  expect((await open(stoppedAsking)).run).toBeUndefined();
  expect(jim.flujo.ai.isThinkingAbout(`${elsewhere} for Jim`)).toBe(true);

  await jim.flujo.ai.goOn(`${elsewhere} for Jim`);
  await jim.isThinkingAbout(answered(asking));
  expect((await open(asking)).run).toBeDefined();
  expect((await open(asking)).run).not.toHaveProperty('waitsFor');
  expect((await open(asking)).run).not.toHaveProperty('agent');
});

it('says that he is busy elsewhere when another FLUJO holds his lease, also after startup reconciliation', async () => {
  const { PersonaFlowDispatcher, listPersonaFlowDispatches, reconcilePersonaFlowDispatches } = jim.dispatcher();
  const otherFlujo = new PersonaFlowDispatcher();
  const otherChat = `other-flujo-chat-${tests}`;
  const asking = `other-flujo-asking-${tests}`;
  await asksIn(asking);
  jim.flujo.part<typeof import('@/backend/execution/flow/runParking')>('backend/execution/flow/runParking').parkRun(asking);
  await waitUntil(
    async () => (await listPersonaFlowDispatches(jim.setup.answerer.id))
      .some(({ state, flowInput }) => state === 'waiting' && flowInput?.conversationId === asking),
    { waitingFor: 'the open question to come to rest' },
  );
  try {
    const otherSubmission = await otherFlujo.submit({
      personaId: jim.setup.answerer.id,
      idempotencyKey: `other-flujo-${tests}`,
      kind: 'interactive_chat',
      source: { kind: 'chat', sourceId: otherChat },
      relationKey: otherChat,
      flowInput: {
        conversationId: otherChat,
        messages: [{ role: 'user', content: `work in other FLUJO ${tests}` }],
        mode: 'conversation',
        source: 'chat',
        userTurn: true,
      },
    }, { waitForCompletion: false });
    await jim.isThinkingAbout(`work in other FLUJO ${tests}`);

    await answer(asking);
    await jim.send('waits');
    await jim.isInHisInbox();
    await waitUntil(
      async () => (await listPersonaFlowDispatches(jim.setup.answerer.id))
        .some(({ state, activityId, flowInput }) => state === 'queued' && Boolean(activityId) && flowInput?.conversationId === asking),
      { waitingFor: 'the answered question to be queued for Jim' },
    );

    const notices = (globalThis as {
      __flujoPersonasAtWork?: Map<string, { busyNotices?: Map<string, { timer?: { clear(): void } }> }>;
    }).__flujoPersonasAtWork?.get('default-workspace')?.busyNotices;
    notices?.forEach(notice => notice.timer?.clear());
    notices?.clear();
    await reconcilePersonaFlowDispatches({ waitForIdle: false });

    await waitUntil(
      async () => (await jim.open()).run?.waitsFor === 'busy' && (await open(asking)).run?.waitsFor === 'busy',
      { timeoutMs: 10_000, waitingFor: 'both waiting chats to say that Jim is busy in another FLUJO' },
    );
    expect((await jim.open()).run).toMatchObject({ waitsFor: 'busy', agent: 'Jim' });
    expect((await open(asking)).run).toMatchObject({ waitsFor: 'busy', agent: 'Jim' });

    await jim.flujo.ai.goOn(`work in other FLUJO ${tests}`);
    await otherFlujo.wait(otherSubmission.dispatch.id);
    await jim.isThinkingAbout(answered(asking));
    expect((await open(asking)).run).not.toHaveProperty('waitsFor');
    await jim.flujo.ai.goOn(answered(asking));
    await jim.isThinkingAbout('waits for Jim');
    expect((await jim.open()).run).not.toHaveProperty('waitsFor');
    jim.flujo.ai.thinks = false;
    await jim.flujo.ai.goOn('waits for Jim');
    await waitUntil(async () => (await jim.open()).row.status === 'completed');
  } finally {
    await otherFlujo.quiesce(jim.setup.answerer.id);
  }
});
