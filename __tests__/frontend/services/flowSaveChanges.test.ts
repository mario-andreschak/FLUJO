import { flowService } from '@/frontend/services/flow';
import type { Flow } from '@/shared/types/flow';
import { simpleAgent, step } from '../agents/testAgent';

const previousFetch = global.fetch;
const sent: { body: { base: Flow; mine: Flow; keepsVersion?: boolean }; outlivesThePage: boolean }[] = [];

beforeEach(() => {
  sent.length = 0;
  global.fetch = jest.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    sent.push({ body, outlivesThePage: init.keepalive === true });
    return Response.json(body.mine);
  }) as unknown as typeof fetch;
});
afterEach(() => { global.fetch = previousFetch; });

const agent = (text: string) => simpleAgent(step('look', 'process', { promptTemplate: text }), step('write', 'process', { promptTemplate: 'Write it.' }));

it('also saves a long Chinese text, which the browser refuses in a request that outlives the page', async () => {
  const text = '写'.repeat(13_000);
  await flowService.saveChanges(agent(text), agent(`${text}好`));
  expect(sent).toMatchObject([{ outlivesThePage: false }]);
});

it('sends only the steps that changed, so a change goes out while the page closes however large the rest is', async () => {
  const rest = step('rest', 'process', { promptTemplate: 'x'.repeat(100_000) });
  const before = { ...agent('Look.'), nodes: [...agent('Look.').nodes, rest] };
  await flowService.saveChanges(before, { ...before, nodes: before.nodes.map(node => node.id === 'look' ? step('look', 'process', { promptTemplate: 'Look twice.' }) : node) }, { keepsVersion: true });
  expect(sent).toMatchObject([{ outlivesThePage: true, body: { keepsVersion: true, base: { nodes: [{ id: 'look' }] }, mine: { nodes: [{ id: 'look' }] } } }]);
});
