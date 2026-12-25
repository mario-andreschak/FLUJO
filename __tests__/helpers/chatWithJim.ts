import type { ChatSetup, SendMessage } from '@/shared/types/chatPage';
import { RealChatServer } from './realChatServer';
import { waitUntil } from './waitFor';

export const policies = ['queue', 'related_only', 'allow_urgent'] as const;

/** A chat with an agent that has memory, in a FLUJO with its real routes, runs and files. */
class ChatWithJim {
  flujo!: RealChatServer;
  /** The chat the test talks in, and who answers there. */
  chat = '';
  setup!: ChatSetup;
  /** One agent for each way to deal with a message while it works. */
  readonly setups = {} as Record<(typeof policies)[number], ChatSetup>;

  async start(): Promise<void> {
    this.flujo = await RealChatServer.start();
    const { passphrase, unlockPrivateFixtureInCurrentWorkspace } = require('../utils/privateProfileFixture') as typeof import('../utils/privateProfileFixture');
    const { ensureTestRole } = require('../enduringAgents/fixtures/personaFactory') as typeof import('../enduringAgents/fixtures/personaFactory');
    await unlockPrivateFixtureInCurrentWorkspace();
    this.flujo.passphrase = passphrase;
    await ensureTestRole();
    for (const interruptionPolicy of policies) this.setups[interruptionPolicy] = await this.newJim(interruptionPolicy, { interruptionPolicy });
  }

  async newJim(idempotencyKey: string, more: object = {}): Promise<ChatSetup> {
    const { TEST_ROLE_VERSION_ID } = require('../enduringAgents/fixtures/personaFactory') as typeof import('../enduringAgents/fixtures/personaFactory');
    const made = await fetch('/v1/personas', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Jim', roleVersionId: TEST_ROLE_VERSION_ID, idempotencyKey, ...more }),
    });
    const { persona } = await made.json() as { persona: { id: string; name: string } };
    return { answerer: { kind: 'memory', id: persona.id, name: persona.name }, apps: [], level: 'never' };
  }

  dispatcher() {
    return this.flujo.part<typeof import('@/backend/services/enduringAgents/personaDispatcher')>('backend/services/enduringAgents/personaDispatcher');
  }

  /** Every answer is given, and what an agent keeps of it for later is written down too. */
  async isDone(): Promise<void> {
    await this.flujo.rest();
    await waitUntil(async () => {
      await this.dispatcher().reconcilePersonaFlowDispatches();
      return (await this.dispatcher().listPersonaFlowDispatches()).every(({ state }) => state !== 'queued' && state !== 'running');
    }, { waitingFor: 'the agents to be done with their work' });
  }

  send(clientId: string, more: Partial<SendMessage> = {}, to = this.chat) {
    return this.flujo.api().sendMessage(to, { clientId, text: `${clientId} for Jim`, when: 'after', setup: this.setup, ...more });
  }

  open() { return this.flujo.api().openChat(this.chat, {}); }

  async said(): Promise<string[]> {
    return (await this.open()).messages.filter(({ role }) => role === 'user').map(({ id }) => id);
  }

  async waiting(): Promise<string[]> {
    return (await this.open()).outbox.map(({ clientId, state }) => `${clientId} ${state}`);
  }

  isSaid(...ids: string[]): Promise<void> {
    return waitUntil(async () => (await this.said()).join() === ids.join(), { waitingFor: `${ids.join()} in the talk` });
  }

  isThinkingAbout(text: string): Promise<void> {
    return waitUntil(() => this.flujo.ai.isThinkingAbout(text), { waitingFor: `Jim to think about ${text}` });
  }

  /** The message lies in the inbox of the agent from now on, and its chat still shows it as waiting. */
  isInHisInbox(): Promise<void> {
    return waitUntil(async () => (await this.dispatcher().listPersonaFlowDispatches(this.setup.answerer.id))
      .some(({ state, flowInput, mailboxItemId }) => state === 'queued' && mailboxItemId && flowInput?.conversationId === this.chat),
    { waitingFor: 'the message in the inbox of Jim' });
  }

  async change(method: 'PATCH' | 'DELETE', body: unknown): Promise<void> {
    const answer = await fetch(`/v1/personas/${this.setup.answerer.id}`, {
      method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    expect(answer.status).toBe(200);
  }

  turn(lifecycleState: 'disabled' | 'idle'): Promise<void> { return this.change('PATCH', { lifecycleState }); }
}

/** Call it once at the top of a test file. */
export function chatWithJim(): ChatWithJim {
  const jim = new ChatWithJim();
  beforeAll(() => jim.start());
  afterEach(async () => {
    jim.flujo.ai.finishAll();
    await jim.isDone();
  });
  afterAll(() => jim.flujo.close());
  return jim;
}
