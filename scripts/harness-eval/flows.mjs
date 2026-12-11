// The eval flows the case set names, built for one throwaway FLUJO. A comparison moves
// the Process steps of the flow it runs to the model under test, so `placeholderModel`
// only has to exist. A sub-flow that flow calls keeps its own steps: each model gets its
// own researcher (subagentFlows), and a step left on the placeholder fails.

export const SERVER_NAME = 'eval';
export const FLOW_IDS = {
  basic: 'eval-basic',
  deferred: 'eval-deferred',
  handoff: 'eval-handoff',
  subagents: 'eval-subagents',
  researcher: 'eval-researcher',
};

const SHOP = 'You work for a small online shop. Use the tools when you need data.';
/** Small enough that the audit logs in group F5 are moved to a stored result. */
export const DEFERRED_RESULT_LIMIT_BYTES = 2048;

const node = (id, type, label, properties = {}) => ({ id, type, position: { x: 0, y: 0 }, data: { type, label, properties } });
const edge = (source, target, edgeType = 'standard') => ({
  id: `${source.id}->${target.id}`, source: source.id, target: target.id, type: 'custom', data: { edgeType },
});

function flow(id, name, nodes, edges) {
  return { id, name, nodes, edges, updatedAt: Date.now() };
}

/** One step bound to the eval server, with every tool or only the ones a basic step offers. */
function toolStep(id, name, placeholderModel, tools, properties = {}) {
  const start = node('start', 'start', 'Start', { promptTemplate: SHOP });
  const step = node('step', 'process', 'assistant', { boundModel: placeholderModel, promptTemplate: 'Help with the request.', ...properties });
  const server = node('tools', 'mcp', 'eval tools', { boundServer: SERVER_NAME, enabledTools: tools.map((tool) => tool.name) });
  return flow(id, name, [start, step, server], [edge(start, step), edge(step, server, 'mcp')]);
}

export function evalFlows(caseSet, placeholderModel) {
  const basicTools = caseSet.tools.filter((tool) => !tool.deferredOnly);
  const basic = toolStep(FLOW_IDS.basic, 'Eval basic step', placeholderModel, basicTools);
  const deferred = toolStep(FLOW_IDS.deferred, 'Eval tools found by search', placeholderModel, caseSet.tools, {
    toolLoading: 'on-demand',
    toolResultLimit: { mode: 'custom', maxBytes: DEFERRED_RESULT_LIMIT_BYTES },
  });

  const handoffStart = node('start', 'start', 'Start', { promptTemplate: SHOP });
  const triage = node('triage', 'process', 'triage', { boundModel: placeholderModel,
    promptTemplate: 'Decide what the customer needs. The writer writes every customer-facing text.' });
  const writer = node('writer', 'process', 'writer', { boundModel: placeholderModel, inputMode: 'isolated',
    promptTemplate: 'Write the text the brief asks for. Reply with the text only.' });
  const handoff = flow(FLOW_IDS.handoff, 'Eval hand-off to an isolated writer', [handoffStart, triage, writer],
    [edge(handoffStart, triage), edge(triage, writer)]);

  return [basic, deferred, handoff];
}

/** The flow a case group runs for one model. */
export const flowIdFor = (flow, modelId) => (flow === 'subagents' ? `${FLOW_IDS.subagents}-${modelId}` : FLOW_IDS[flow]);

/**
 * The sub-agent flows for one model. A comparison moves only the flow it runs to the model,
 * so a hand-off into the researcher would run whatever model the researcher's own step has:
 * here that is the model under test.
 */
export function subagentFlows(modelId) {
  const researcherId = `${FLOW_IDS.researcher}-${modelId}`;
  const researcherStart = node('start', 'start', 'Start');
  const researcherStep = node('step', 'process', 'research', { boundModel: modelId, promptTemplate: 'Research the question and answer briefly.' });
  const researcher = flow(researcherId, `Eval researcher ${modelId}`, [researcherStart, researcherStep], [edge(researcherStart, researcherStep)]);

  const subStart = node('start', 'start', 'Start', { promptTemplate: SHOP });
  const lead = node('step', 'process', 'lead', { boundModel: modelId, promptTemplate: 'Help with the request.' });
  const sub = node('researcher', 'subflow', 'researcher', { subflowId: researcherId, name: 'researcher', inputMode: 'isolated' });
  const subagents = flow(flowIdFor('subagents', modelId), `Eval sub-agent routes ${modelId}`, [subStart, lead, sub], [edge(subStart, lead), edge(lead, sub)]);
  return [researcher, subagents];
}

/** MCP tool definitions the stub server lists, from the case set. */
export function serverTools(caseSet) {
  return caseSet.tools.map(({ name, description, properties, required }) => ({
    name, description, inputSchema: { type: 'object', properties: properties ?? {}, ...(required ? { required } : {}) },
  }));
}
