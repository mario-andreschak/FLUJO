import { newAgent } from '@/frontend/components/Agents/create/newAgent';
import { flowService } from '@/frontend/services/flow';
import { CIRCLE_MESSAGE } from '@/backend/execution/flow/flowCallChain';
import type { Model } from '@/shared/types/model';
import { RealChatServer } from '../helpers/realChatServer';
import { waitUntil } from '../helpers/waitFor';

const PLAYED: Model = { id: 'played', name: 'played', provider: 'openai', adapter: 'openai', ApiKey: 'played' };

let flujo: RealChatServer;

beforeAll(async () => {
  flujo = await RealChatServer.start();
  const { passphrase, unlockPrivateFixtureInCurrentWorkspace } = require('../utils/privateProfileFixture') as typeof import('../utils/privateProfileFixture');
  await unlockPrivateFixtureInCurrentWorkspace();
  flujo.passphrase = passphrase;
});

afterEach(async () => {
  flujo.ai.thinks = false;
  flujo.ai.finishAll();
  await flujo.rest();
});

afterAll(async () => { await flujo.close(); });

const agentThatCalls = async (name: string) => {
  const agent = newAgent(name, {
    name: 'Ask', model: PLAYED, instructions: 'Ask your colleague.',
    apps: [{ server: 'flujo', name: 'FLUJO', tools: ['execute_flow'] }],
  });
  expect((await flowService.addFlow(agent)).success).toBe(true);
  return agent;
};

it.each([
  ['itself', ['Alone']],
  ['each other', ['Anna', 'Bert']],
])('stops agents that call %s again and again with execute_flow', async (_whom, names) => {
  const agents = await Promise.all(names.map(agentThatCalls));
  const { encodeToolName } = flujo.part<typeof import('@/backend/execution/flow/handlers/toolNamespace')>('backend/execution/flow/handlers/toolNamespace');
  const tool = encodeToolName('flujo', 'execute_flow');
  flujo.ai.thinks = true;
  const chatId = `circle-${names[0]}`;
  await flujo.api().sendMessage(chatId, {
    clientId: 'first', text: 'round-0', when: 'after',
    setup: { answerer: { kind: 'agent', id: agents[0].id, name: agents[0].name }, apps: [], level: 'never' },
  });
  let round = 0;
  const heardIt = () => flujo.ai.told.some(told => told.includes(CIRCLE_MESSAGE));
  while (!heardIt() && round < 40) {
    const words = `round-${round}`;
    await waitUntil(() => flujo.ai.isThinkingAbout(words) || heardIt(), { waitingFor: `an agent to hear ${words}` });
    if (heardIt()) break;
    round += 1;
    await flujo.ai.goOn(words, [{ name: tool, args: { flow: names[round % names.length], input: `round-${round}` } }]);
    await waitUntil(() => flujo.ai.told.at(-1)!.includes(`round-${round}`), { waitingFor: `an agent to hear round-${round}` });
    expect(heardIt() || !flujo.ai.told.at(-1)!.includes(words)).toBe(true);
  }
  expect(heardIt()).toBe(true);
  expect(round).toBeLessThan(25);
});
