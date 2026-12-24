/** @jest-environment node */
/** The AI that builds an agent knows every tool and every agent there is (audit 82). */
const tools = Array.from({ length: 300 }, (_, index) => ({ name: `tool_${index}`, description: `Does thing ${index}. ${'More about it. '.repeat(400)}` }));
const flows = Array.from({ length: 120 }, (_, index) => ({ id: `flow-${index}`, name: `Agent ${index}`, nodes: [], edges: [] }));

jest.mock('@/backend/services/model', () => ({ modelService: { loadModels: jest.fn(async () => []) } }));
jest.mock('@/backend/services/flow', () => ({ flowService: { loadFlows: jest.fn(async () => flows) } }));
jest.mock('@/backend/services/mcp', () => ({ mcpService: {
  loadServerConfigs: jest.fn(async () => [{ name: 'big' }]),
  getServerStatus: jest.fn(async () => ({ status: 'connected' })),
  listServerTools: jest.fn(async () => ({ tools })),
} }));

import { gatherGenerationContext } from '@/backend/services/flow/generationContext';
import { shortenToFit } from '@/shared/utils/shortenToFit';

it('lists every tool and every agent by name, and shares the room among the descriptions', async () => {
  const { catalog } = await gatherGenerationContext(200_000);
  for (const { name } of tools) expect(catalog).toContain(`${name} — Does thing`);
  for (const { name } of flows) expect(catalog).toContain(`"${name}"`);
  expect(catalog).not.toMatch(/and \d+ more/);
  expect(catalog.length).toBeLessThan(200_000 * 4 / 10);
});

it('gives an AI with a larger context window more of each description', async () => {
  const small = await gatherGenerationContext(200_000);
  const large = await gatherGenerationContext(100_000_000);
  expect(large.catalog.length).toBeGreaterThan(small.catalog.length);
  expect(large.catalog).toContain(tools[0].description.trim());
});

it('shortens only the longest texts, and none when all fit', () => {
  expect(shortenToFit(['ab', 'abcdefgh', 'abcdefghij'], 10)).toEqual(['ab', 'abcd…', 'abcd…']);
  expect(shortenToFit(['ab', 'abcd'], 6)).toEqual(['ab', 'abcd']);
  expect(shortenToFit(['ab'], 0)).toEqual(['']);
});
