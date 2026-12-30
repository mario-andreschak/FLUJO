/** @jest-environment node */
/** An outside agent as an AI of this FLUJO. It is a server of its own here, and everything on FLUJO's side is real. */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { Model } from '@/shared/types/model';
import { A2A_UNREACHABLE_STATUS } from '@/shared/a2aModels';
import { prepareProviderWire } from '@/backend/execution/flow/handlers/providerWire';
import { deleteA2APeer } from '@/backend/services/a2a';
import { chatStart, isWaitingForA2AAnswer, loadA2AChatMemory, saveA2AChatMemory } from '@/backend/services/a2a/chatMemory';
import { a2aModelFor } from '@/backend/services/a2a/peers';
import { runForLinkedMachine } from '@/backend/services/fleet/fleetCaller';
import { modelService } from '@/backend/services/model';
import { A2AAdapter } from '@/backend/services/model/adapters/a2aAdapter';
import type { CompletionInput } from '@/backend/services/model/adapters/types';
import { startA2AAgent, type A2AAgentStandIn } from '../helpers/a2aAgent';
import { waitUntil } from '../helpers/waitFor';
import { pausesAreOverAtOnce } from '../helpers/shortPauses';

const saveA2AChatMemoryMock = jest.fn();
jest.mock('@/backend/services/a2a/chatMemory', () => ({
  ...jest.requireActual('@/backend/services/a2a/chatMemory'),
  saveA2AChatMemory: (...args: unknown[]) => saveA2AChatMemoryMock(...args),
}));

let dataDir: string;
let agent: A2AAgentStandIn;
let model: Model;

const says = (role: 'user' | 'assistant' | 'system', content: string) => ({ role, content }) as FlujoChatMessage;

async function ask(messages: FlujoChatMessage[], extra: Partial<CompletionInput> = {}): Promise<string> {
  const { completion } = await new A2AAdapter().createCompletion({
    caller: 'flujo', model, messages, conversationId: 'chat-1', nodeId: 'step-1', ...extra,
  } as unknown as CompletionInput);
  return completion.choices[0].message.content ?? '';
}

const texts = () => agent.asked.map(({ text }) => text);

beforeEach(async () => {
  const actualMemory = jest.requireActual<typeof import('@/backend/services/a2a/chatMemory')>('@/backend/services/a2a/chatMemory');
  saveA2AChatMemoryMock.mockReset().mockImplementation(actualMemory.saveA2AChatMemory);
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-a2a-adapter-'));
  process.env.FLUJO_DATA_DIR = dataDir;
  agent = await startA2AAgent('Reviewer');
  await agent.connect('peer_1');
  model = await a2aModelFor('peer_1');
});

afterEach(async () => {
  await agent.goAway();
  delete process.env.FLUJO_DATA_DIR;
  await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe('the chat an outside agent gets', () => {
  const first = [says('system', 'Be brief.'), says('user', 'Is this safe?')];
  const second = [...first, says('assistant', 'Reviewer says yes.'), says('user', 'And this?')];

  it('is the whole chat at first and then only what is new, in the conversation it knows', async () => {
    await expect(ask(first)).resolves.toBe('Reviewer says yes.');
    await ask(second);
    expect(texts()).toEqual(['System:\nBe brief.\n\nUser:\nIs this safe?', 'And this?']);
    expect(agent.asked[0].contextId).toBeUndefined();
    expect(agent.asked[1].contextId).toMatch(/^context-/);
  });

  it('never names a folder of this computer', async () => {
    const wire = await prepareProviderWire(model.id, model, [{ ...says('user', 'Is this safe?'), workingFolder: '/home/me/app' }], undefined, undefined);
    if (!('apiMessages' in wire)) throw new Error('No wire');
    await ask(wire.apiMessages as FlujoChatMessage[]);
    expect(texts()).toEqual(['Is this safe?']);
  });

  it('names no file of this computer when a picture was made before', async () => {
    const made = { ...says('assistant', ''), id: 'made', timestamp: 1, media: [{ type: 'image', name: 'house.png', mimeType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', localPath: 'C:\\me\\house.png' }] };
    const wire = await prepareProviderWire(model.id, model, [says('user', 'Paint.'), made, says('user', 'What is it?')] as FlujoChatMessage[], undefined, undefined);
    if (!('apiMessages' in wire)) throw new Error('No wire');
    await ask(wire.apiMessages as FlujoChatMessage[]);
    expect(texts()[0]).toContain('house.png');
    expect(texts()[0]).not.toMatch(/C:|flujo:|read_resource/);
  });

  it('is the whole chat again, in a new conversation, when an earlier message was changed or taken out', async () => {
    await ask(first);
    await ask([says('system', 'Be brief.'), says('user', 'Is that safe?'), ...second.slice(2)]);
    expect(agent.asked[1]).toEqual({ text: expect.stringContaining('Is that safe?') });
    await ask([says('user', 'And this?'), says('assistant', 'Reviewer says yes.'), says('user', 'So?')]);
    expect(agent.asked[2]).toEqual({ text: expect.not.stringContaining('Is that safe?') });
  });

  it('is the whole chat once more when the agent began a new conversation instead of going on', async () => {
    await ask(first);
    let turns = 0;
    agent.think = () => ({ answer: `Answer ${turns += 1}.`, contextId: 'begun-anew' });
    await expect(ask(second)).resolves.toBe('Answer 2.');
    expect(texts().slice(1)).toEqual(['And this?', expect.stringContaining('Is this safe?')]);
  });

  it('answers the question the agent asked back, and only that', async () => {
    agent.think = ({ taskId }) => (taskId ? { answer: 'Then yes.' } : { answer: 'Which region?', state: 'input-required' });
    await expect(ask(first)).resolves.toBe('Which region?');
    const answered = [...first, says('assistant', 'Which region?'), says('user', 'Europe.')];
    await expect(ask(answered)).resolves.toBe('Then yes.');
    await ask([...answered, says('assistant', 'Then yes.'), says('user', 'Thanks.')]);
    expect(agent.asked.map(({ taskId }) => taskId)).toEqual([undefined, 'task-1', undefined]);
  });

  it('comes in the skill the person picked', async () => {
    model = await a2aModelFor('peer_1', 'read');
    await ask(first);
    expect(agent.asked[0].skillId).toBe('read');
    await expect(a2aModelFor('peer_1', 'gone')).rejects.toThrow('no longer offers');
  });

  it('is kept apart for each step of a chat, and for each chat', async () => {
    await ask(first);
    await ask(second, { nodeId: 'step-2' });
    await ask(second, { conversationId: 'chat-2' });
    expect(texts().slice(1).every((text) => text.includes('Is this safe?'))).toBe(true);
  });
});

describe('a question an outside agent works on', () => {
  const question = [says('user', 'Long one.')];

  it('is not asked again after a restart: FLUJO goes on waiting for its answer', async () => {
    agent.think = () => 'works';
    const before = ask(question);
    await waitUntil(() => isWaitingForA2AAnswer('chat-1'));
    const afterRestart = ask(question);
    agent.finish('Done at last.');
    await expect(Promise.all([before, afterRestart])).resolves.toEqual(['Done at last.', 'Done at last.']);
    expect(agent.asked).toHaveLength(1);
    expect(await isWaitingForA2AAnswer('chat-1')).toBe(false);
  });

  it('follows the accepted task when saving its pointer fails once', async () => {
    const actualMemory = jest.requireActual<typeof import('@/backend/services/a2a/chatMemory')>('@/backend/services/a2a/chatMemory');
    let failed = false;
    saveA2AChatMemoryMock.mockImplementation((...args: Parameters<typeof actualMemory.saveA2AChatMemory>) => {
      if (!failed && args[1].running) {
        failed = true;
        return Promise.reject(new Error('pointer save failed'));
      }
      return actualMemory.saveA2AChatMemory(...args);
    });
    agent.think = () => 'works';

    const answer = ask(question);
    await waitUntil(() => agent.asked.length === 1);
    agent.finish('Done once.');

    await expect(answer).resolves.toBe('Done once.');
    expect(agent.asked).toHaveLength(1);
  });

  it('is asked again after a restart when the agent no longer knows it', async () => {
    const owner = { conversationId: 'chat-1', nodeId: 'step-1', modelId: model.id };
    agent.think = () => 'works';
    const stop = new AbortController();
    const before = ask(question, { signal: stop.signal });
    await waitUntil(() => isWaitingForA2AAnswer('chat-1'));
    const memory = await loadA2AChatMemory(owner);
    stop.abort();
    await expect(before).rejects.toThrow('Stopped. The agent ended its task.');
    expect(agent.cancelled).toEqual(['task-1']);
    expect(await isWaitingForA2AAnswer('chat-1')).toBe(false);

    await saveA2AChatMemory(owner, memory);
    agent.forgetsTasks = true;
    agent.think = () => ({ answer: 'Asked anew.' });
    await expect(ask(question)).resolves.toBe('Asked anew.');
  });

  it('is ended at the agent when the person asks something else instead', async () => {
    const owner = { conversationId: 'chat-1', nodeId: 'step-1', modelId: model.id };
    await saveA2AChatMemory(owner, { running: { ...chatStart([{ role: 'user', text: 'Long one.' }]), taskId: 'task-1' } });
    agent.think = () => 'works';
    const other = new AbortController();
    void ask(question, { conversationId: 'chat-2', signal: other.signal }).catch(() => undefined);
    await waitUntil(() => agent.asked.length === 1);
    agent.think = () => ({ answer: 'Short.' });
    await expect(ask([says('user', 'Short one.')])).resolves.toBe('Short.');
    await waitUntil(() => agent.cancelled.length === 1);
    expect(agent.cancelled).toEqual(['task-1']);
    other.abort();
  });

  it('waits while the agent is away, and the person sees it', async () => {
    pausesAreOverAtOnce();
    await agent.goAway();
    const states: unknown[] = [];
    const waiting = ask([says('user', 'Are you there?')], { onSessionEvent: (event) => { states.push(event); } } as Partial<CompletionInput>);
    await waitUntil(() => states.length > 0);
    await agent.comeBack();
    await expect(waiting).resolves.toBe('Reviewer says yes.');
    expect(states).toEqual([{ kind: A2A_UNREACHABLE_STATUS, state: 'waiting' }, { kind: A2A_UNREACHABLE_STATUS, state: 'back' }]);
    expect(agent.asked).toHaveLength(1);
  }, 60_000);

  it('goes to the next AI of a fallback list when the agent is away', async () => {
    await agent.goAway();
    await expect(ask([says('user', 'Are you there?')], { keepTrying: false })).rejects.toMatchObject({ status: 503, code: 'a2a_agent_unreachable' });
  });

  it('ends with the reason when the agent refuses or was removed', async () => {
    agent.think = () => ({ answer: 'Quota used up.', state: 'failed' });
    await expect(ask([says('user', 'Hello')])).rejects.toMatchObject({ message: 'Quota used up.', status: 400 });
    await deleteA2APeer('peer_1');
    await expect(ask([says('user', 'Hello')])).rejects.toMatchObject({ message: expect.stringContaining('no longer connected'), status: 404 });
  });
});

describe('who may ask an outside agent', () => {
  it('is not another app or another machine, because the agent works with the access of the person here', async () => {
    const asOutsideApp = await modelService.generateChatCompletion({ caller: 'outside-app', modelIdentifier: model.id, messages: [says('user', 'Hello')] as never });
    expect(asOutsideApp.success).toBe(false);
    expect((await modelService.loadModelsFor('outside-app')).map(({ id }) => id)).not.toContain(model.id);
    await expect(runForLinkedMachine('m_abcdefghijklmnopqrstuvwxyz', () => ask([says('user', 'Hello')]))).rejects.toMatchObject({ status: 403 });
    expect(agent.asked).toEqual([]);
  });
});
