/**
 * What is drawn on the map after the step of a person is what happens. The lines are drawn by the code of the map, and
 * the agent then runs through the real engine: real conversion, nodes, decision and saved state. No model is called.
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { connectSteps, lineOfPerson, setBothWays } from '@/frontend/components/Agents/map/mapEdits';
import { answersOf } from '@/frontend/components/Agents/steps/stepTree';
import { separateLines, setAfterAnswer } from '@/frontend/components/Agents/steps/wayEdits';
import type { Flow } from '@/shared/types/flow';
import { agentOf, step } from '../frontend/agents/testAgent';

jest.mock('@/backend/services/flow', () => ({ flowService: { getFlow: async () => null, loadFlows: async () => [] } }));
jest.mock('@/backend/execution/flow/validateFlowForRun', () => ({
  validateFlowForRun: async () => ({ isRunnable: true, issues: [] }),
  validateFlowObjectForRun: async () => ({ isRunnable: true, issues: [] }),
}));

import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import { applyApprovalDecision } from '@/backend/execution/flow/resumeAfterApproval';
import { runFlow } from '@/backend/execution/flow/runFlow';
import { parseHumanTaskCall } from '@/utils/shared/humanStep';

jest.setTimeout(30_000);

/** Start -> Draft -> Ask -> Send -> End, as a person has it before drawing the way back. */
const drawn = (id: string): Flow => ({
  ...agentOf([
    step('start', 'start'), step('draft', 'static', { outputTemplate: 'Dear Ben' }), step('ask', 'human', { mode: 'approval', prompt: 'Send it?' }),
    step('send', 'static', { outputTemplate: 'Sent.' }), step('end', 'finish'),
  ], ['start>draft', 'draft>ask', 'ask>send', 'send>end']),
  id,
});

/** Both ends of a line as the map gives them: a line started at a dot on top has its ends the other way round. */
const fromNoOfAsk = { source: 'ask', sourceHandle: 'human-no', target: 'draft', targetHandle: 'static-top' };
const fromTopOfAsk = { source: 'draft', sourceHandle: 'static-bottom', target: 'ask', targetHandle: 'human-top' };

describe('The lines after the step of a person', () => {
  let dataDir: string;
  const before = process.env.FLUJO_DATA_DIR;

  beforeEach(async () => {
    dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-lines-'));
    process.env.FLUJO_DATA_DIR = dataDir;
    FlowExecutor.clearFlowCache();
    FlowExecutor.conversationStates.clear();
  });
  afterEach(async () => {
    FlowExecutor.conversationStates.clear();
    if (before === undefined) delete process.env.FLUJO_DATA_DIR;
    else process.env.FLUJO_DATA_DIR = before;
    await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 5 }).catch(() => undefined);
  });

  /** Runs the agent to the question, answers it, and says whether the person is asked again. */
  async function after(agent: Flow, action: 'approve' | 'reject'): Promise<string> {
    const conversationId = `${agent.id}-${action}`;
    const run = { conversationId, source: 'api' as const, mode: 'conversation' as const, flujo: true };
    const asked = await runFlow({ ...run, flowDefinition: agent, prompt: 'Go.', userTurn: true });
    expect(asked.status).toBe('awaiting_tool_approval');
    const state = FlowExecutor.conversationStates.get(conversationId)!;
    const [call] = state.pendingToolCalls!;
    await applyApprovalDecision(state, call.id, action, { answer: { digest: parseHumanTaskCall(call)!.digest }, channel: 'chat' });
    const done = await runFlow(run);
    return done.status === 'awaiting_tool_approval' ? 'asked again' : done.outputText ?? '';
  }

  it('lets a no go back and a yes go on when the line starts at the no', async () => {
    const agent = connectSteps(drawn('from-no'), fromNoOfAsk, false);
    expect(await after(agent, 'approve')).toBe('Sent.');
    expect(await after(agent, 'reject')).toBe('asked again');
  });

  it('asks which answer a second line is for, and does what was chosen', async () => {
    const agent = drawn('chosen');
    expect(lineOfPerson(agent, fromTopOfAsk, true)).toEqual({ person: 'ask', to: 'draft', answer: undefined });
    expect(connectSteps(agent, fromTopOfAsk, true)).toBe(agent);

    const back = setAfterAnswer(agent, 'ask', 'rejected', { step: 'draft' });
    expect(await after(back, 'approve')).toBe('Sent.');
    expect(await after(back, 'reject')).toBe('asked again');
  });

  it('says of an old double line that a yes goes back, and repairs it only when asked', async () => {
    const line = drawn('old');
    const old = { ...line, edges: line.edges.map(edge => edge.id === 'draft>ask' ? { ...edge, data: { ...edge.data, bidirectional: true } } : edge) };
    const [yes] = answersOf(old, old.nodes[2]);
    expect(yes).toMatchObject({ answer: 'accepted', to: { id: 'draft' } });
    expect(await after(old, 'approve')).toBe('asked again');

    const repaired = { ...separateLines(old, 'ask'), id: 'repaired' };
    expect(answersOf(repaired, repaired.nodes[2])).toMatchObject([{ answer: 'accepted', to: { id: 'send' } }, { answer: 'rejected', to: { id: 'draft' } }]);
    expect(await after(repaired, 'approve')).toBe('Sent.');
    expect(await after(repaired, 'reject')).toBe('asked again');
  });

  it('offers no line for both directions into the step of a person', () => {
    const agent = drawn('both');
    expect(connectSteps(agent, { ...fromTopOfAsk, source: 'ask', target: 'draft', sourceHandle: 'human-top', targetHandle: 'static-bottom' }, false)
      .edges.some(edge => edge.data?.bidirectional)).toBe(false);
    expect(setBothWays(agent, 'nothing', true).edges).toEqual(agent.edges);
  });
});
