/**
 * Ask FLUJO's prompt names only the tools its chat really has (#1701): a model told
 * about filesystem, bash or browser tools it does not have keeps trying them.
 */
import { ASK_FLUJO_SYSTEM_PROMPT, ASK_FLUJO_TOOLS } from '@/frontend/components/AskFlujo/askFlujoPrompt';
import { DEFAULT_FLUJO_AGENT_TOOLS } from '@/backend/services/flow/defaultAgent';

it('names its own tool and no tool of the shipped servers it is not given', () => {
  for (const tool of ASK_FLUJO_TOOLS) expect(ASK_FLUJO_SYSTEM_PROMPT).toContain(tool);
  const notGiven = Object.values(DEFAULT_FLUJO_AGENT_TOOLS).flat().filter((tool) => !(ASK_FLUJO_TOOLS as readonly string[]).includes(tool));
  for (const tool of notGiven) expect(ASK_FLUJO_SYSTEM_PROMPT).not.toMatch(new RegExp(`\\b${tool}\\b`));
  expect(ASK_FLUJO_SYSTEM_PROMPT).not.toMatch(/filesystem, bash|browser MCP tools/);
});
