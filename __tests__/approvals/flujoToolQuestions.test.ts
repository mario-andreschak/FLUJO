/** Every tool of FLUJO's own app either only looks, or has a question that a person can answer. */
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { needsApproval, type ChatPlace, type ToolAction } from '@/backend/services/approvals/needsApproval';
import { internalToolDefinitions } from '@/backend/services/mcp/internalTools';
import { FLUJO_TOOLS, isAskedFlujoTool } from '@/shared/flujoTools';
import { a2aToolDefinitions } from '../../mcp-servers/flujo/src/a2aTools';
import { fleetToolDefinitions } from '../../mcp-servers/flujo/src/fleetTools';

const offered = [...internalToolDefinitions(), ...fleetToolDefinitions() as Tool[], ...a2aToolDefinitions() as Tool[]];
const place: ChatPlace = {
  folder: '/shop', keptByFlujo: [], start: '/shop', home: '/home/anna', isWindows: false,
  leadsTo: async file => file, exists: async () => false, foldersIn: async () => [], goneForGood: async () => undefined,
};
const asked = (action: ToolAction, atLeast?: 'ask') => needsApproval(atLeast ? 'never' : 'ask', action, place, [], atLeast);
const own = (tool: string, args = {}): ToolAction => ({ kind: 'own', tool, args });
const ofFlujo = (tool: string, args = {}): ToolAction => ({ kind: 'flujo', app: 'flujo', tool, args });

it('is described in src/shared/flujoTools.ts, with arguments it really has', () => {
  const inPlans = ['name', 'description'];
  const wrong = offered.flatMap(({ name, inputSchema }) => {
    if (!(name in FLUJO_TOOLS)) return [`${name}: say in src/shared/flujoTools.ts what it does, and in src/frontend/i18n/catalogs/flujoTools.ts how FLUJO asks before it`];
    const { about = [], said } = FLUJO_TOOLS[name as keyof typeof FLUJO_TOOLS] as { about?: readonly string[]; said?: string };
    const known = [...Object.keys(inputSchema.properties ?? {}), ...('spec' in (inputSchema.properties ?? {}) ? inPlans : [])];
    return [...about, ...(said ? [said] : [])].filter(argument => !known.includes(argument)).map(argument => `${name} has no argument "${argument}"`);
  });
  expect(wrong).toEqual([]);
});

it.each([undefined, 'ask'] as const)('is not asked about when it only looks for something, also where every use of a tool is asked (%s)', async (atLeast) => {
  const looks = Object.entries(FLUJO_TOOLS).filter(([, { does }]) => does === 'looks').map(([tool]) => ofFlujo(tool));
  const answers = await Promise.all([...looks, own('list_mcp_resources'), own('search_tools'), own('register_tools')].map(action => asked(action, atLeast)));
  expect(answers.filter(({ ask }) => ask)).toEqual([]);
  expect(looks.length).toBeGreaterThan(20);
});

it('is asked about when it changes something, and always in words of its own', async () => {
  for (const { name } of offered.filter(({ name }) => isAskedFlujoTool(name))) {
    expect(await asked(ofFlujo(name, { registerUrl: 'https://example.com' }))).toMatchObject({ ask: true });
  }
  expect((await asked(ofFlujo('call_mcp_tool', { server: ['bash'], tool: 'run' }))).ask).toBe(true);
});
