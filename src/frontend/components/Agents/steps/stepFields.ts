import omit from 'lodash/omit';
import type { Places } from '@/frontend/components/shared/setup/savedFields';
import type { FlowNode, NodeType } from '@/shared/types/flow';

const FIXED_NAME: Places = { name: { as: 'words', label: 'setup.step.innerName' } };
const ANSWER_KEPT: Places = { captureVariable: 'own', captureResource: 'own', captureKv: 'own' };
const ASKS: Places = { requireApprovalFor: { as: 'lines', label: 'setup.step.askFor', help: 'setup.step.askFor.help' } };

/** What each kind of step saves, and where a person finds it. `everySettingHasAControl.test.ts` compares it with what the engine reads. */
export const STEP_FIELDS: Record<NodeType, Places> = {
  start: { ...FIXED_NAME, promptTemplate: 'own' },
  finish: FIXED_NAME,
  process: {
    ...ANSWER_KEPT,
    ...ASKS,
    name: 'own',
    nameIsCustom: 'kept',
    promptTemplate: 'own',
    boundModel: 'own',
    modelName: 'kept',
    inputMode: 'own',
    isolatedPrompt: 'own',
    allowCallerPrompt: 'own',
    outputMode: 'own',
    reasoningEffort: 'own',
    thinkingLevel: 'own',
    serviceTier: 'own',
    temperature: 'own',
    ultracode: 'own',
    maxTurns: 'own',
    maxTokens: 'own',
    requireApprovalForWrites: 'own',
    allowQuestion: 'own',
    enableTodoTool: 'own',
    toolLoading: 'own',
    codeMode: 'own',
    toolResultLimit: 'own',
    excludeModelPrompt: 'own',
    excludeStartNodePrompt: 'own',
    excludeSystemPrompt: 'own',
    excludeSystemPromptSections: 'own',
    systemPromptPolicy: 'own',
    personaTools: 'own',
    allowedTools: 'own',
    mcpNodes: 'own',
    resourceNodes: 'own',
    compactionMode: { as: 'choice', label: 'setup.step.shortens', options: { auto: 'setup.step.shortens.auto', off: 'setup.step.shortens.off' } },
    compactionKeepTokens: { as: 'number', label: 'setup.step.shortens.keep' },
    terminalRouting: { as: 'choice', label: 'setup.step.ends', options: { 'tool-free': 'setup.step.ends.noTool' } },
    toolSets: { as: 'lines', label: 'setup.step.toolSets', help: 'setup.step.toolSets.help' },
    workflowScript: { as: 'text', label: 'setup.step.script' },
  },
  subflow: {
    ...ANSWER_KEPT,
    name: 'own',
    subflowId: 'own',
    promptTemplate: 'own',
    inputMode: 'own',
    outputMode: 'own',
    allowCallerPrompt: 'own',
    spawnBriefs: 'own',
    parallelSubflowIds: 'own',
    parallelSubflowIdsVar: 'own',
    concurrencyLimit: 'own',
    joinSeparator: 'own',
    errorStrategy: 'own',
    mapOverList: 'own',
    itemSplit: 'own',
    saveConversation: 'own',
    sessionScope: 'own',
    sessionKey: 'own',
    sessionInputMode: 'own',
    sessionTurnCap: 'own',
    detachedPollIntervalMs: { as: 'number', label: 'setup.step.looksAgain' },
    detachedMaxRuntimeMs: { as: 'number', label: 'setup.step.longest' },
  },
  static: {
    ...ASKS,
    name: 'own',
    entries: 'own',
    injectOnce: 'own',
    outputTemplate: 'own',
    rules: 'own',
    decisionVariable: 'own',
    mcpNodes: 'own',
    requireApprovalForWrites: { as: 'yesNo', label: 'agentEdit.askFirst' },
  },
  human: {
    name: FIXED_NAME.name,
    title: 'own',
    mode: 'own',
    prompt: 'own',
    fields: 'own',
    review: { inside: { source: 'own', variable: 'own', format: 'own' } },
    outputVariable: 'own',
    timeoutMinutes: 'own',
    onReject: 'own',
    onTimeout: 'own',
    rejectedText: 'own',
    timedOutText: 'own',
  },
  signal: { ...FIXED_NAME, topic: 'own', payloadTemplate: 'own' },
  mcp: {
    ...FIXED_NAME,
    nameIsCustom: 'kept',
    boundServer: 'own',
    enabledTools: 'own',
    enabledResources: 'own',
    toolTimeout: 'own',
    roots: 'own',
    toolParameterPresets: 'own',
  },
  resource: {
    ...FIXED_NAME,
    scope: 'own',
    runName: 'own',
    boundServer: 'own',
    uri: 'own',
    mimeType: { as: 'words', label: 'setup.step.fileKind' },
  },
  trigger: { ...FIXED_NAME, executionId: 'kept' },
};

/** What the map only needs while it is drawn. */
const WHILE_DRAWN = ['data', 'selected', 'dragging', 'resizing', 'measured'];
const DRAWN: Places = { id: 'kept', type: 'kept', position: 'kept', width: 'kept', height: 'kept' };

export const stepPlaces = (type: string): Places => ({
  ...DRAWN,
  label: { as: 'words', label: 'agentEdit.stepName' },
  description: { as: 'text', label: 'setup.step.note' },
  properties: { inside: STEP_FIELDS[type as NodeType] ?? STEP_FIELDS.process, isOffered: true },
});

/** A step as its file holds it, with what it does before what the map needs. */
export const savedStep = (step: FlowNode): Record<string, unknown> => ({ ...step.data, ...omit(step, WHILE_DRAWN) });

export const WAY_FIELDS: Places = {
  id: 'kept',
  type: 'kept',
  source: 'kept',
  target: 'kept',
  sourceHandle: 'kept',
  targetHandle: 'kept',
  animated: 'kept',
  style: 'kept',
  markerStart: 'kept',
  markerEnd: 'kept',
  data: {
    inside: {
      condition: 'own',
      edgeType: 'kept',
      bidirectional: 'kept',
      humanOutcome: { as: 'choice', label: 'setup.step.wayFor', options: { accepted: 'setup.step.wayFor.accepted', rejected: 'setup.step.wayFor.rejected', timed_out: 'setup.step.wayFor.timedOut' } },
    },
  },
};
