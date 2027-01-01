import type { Places, PlacesOf } from '@/frontend/components/shared/setup/savedFields';
import type { ChatSetup } from '@/shared/types/chatPage';
import type { FlowEventTriggerConfig, McpPollEvaluate, PlannedExecution, TriggerConfig, TriggerType } from '@/shared/types/plannedExecution';

const OUTPUT_MATCH: PlacesOf<NonNullable<FlowEventTriggerConfig['outputMatch']>> = {
  contains: 'own',
  regex: { as: 'words', label: 'setup.automation.pattern' },
};

const EVALUATE: PlacesOf<McpPollEvaluate> = {
  mode: { as: 'choice', label: 'setup.automation.compare', options: { 'on-change': 'setup.automation.compare.all', 'new-items': 'setup.automation.compare.entries' } },
  itemsPath: { as: 'words', label: 'setup.automation.entries', help: 'setup.automation.entries.help' },
  idField: { as: 'words', label: 'setup.automation.entryId', help: 'setup.automation.entryId.help' },
  condition: 'own',
  modelId: 'own',
  flowId: 'own',
  maxCallsPerDay: 'own',
};

/** What each way to start saves. */
const TRIGGER_FIELDS: { [Type in TriggerType]: PlacesOf<Extract<TriggerConfig, { type: Type }>> } = {
  schedule: { type: 'own', cron: 'own', timezone: 'own', catchUp: 'own', everyWeeks: 'own' },
  webhook: { type: 'own', token: 'own', allowExternal: 'own' },
  'file-watch': { type: 'own', path: 'own', glob: 'own', events: 'own', debounceMs: 'own' },
  'mcp-poll': { type: 'own', serverName: 'own', toolName: 'own', args: 'own', cron: 'own', timezone: 'own', intervalMs: 'own', evaluate: { inside: EVALUATE } },
  'mcp-event': { type: 'own', serverName: 'own', source: 'own', eventName: 'own', delivery: 'own', arguments: 'own', secret: 'secret', steerConversationId: 'own' },
  'url-watch': { type: 'own', url: 'own', cron: 'own', timezone: 'own' },
  'flow-event': { type: 'own', source: 'own', on: 'own', outputMatch: { inside: OUTPUT_MATCH, isOffered: true }, maxChainDepth: 'own', minIntervalMs: 'own' },
};

/** Shown only once the app says what its tool or its event wants to know. */
const SAID_BY_THE_FORM = ['args', 'arguments'];

/** What the form of a way to start has a control for, whatever was chosen in it. */
export const controlsOfStart = (type: TriggerType): string[] =>
  Object.entries(TRIGGER_FIELDS[type]).filter(([name, place]) => place === 'own' && !SAID_BY_THE_FORM.includes(name)).map(([name]) => `trigger.${name}`);

const GIVEN: PlacesOf<Required<NonNullable<PlannedExecution['given']>>> = {
  instructions: 'own',
  apps: 'own',
  options: {
    isOffered: true,
    inside: {
      effort: { as: 'words', label: 'setup.automation.effort' },
      speed: { as: 'words', label: 'setup.automation.speed' },
      temperature: { as: 'number', label: 'setup.automation.creativity' },
      maxTokens: { as: 'number', label: 'setup.automation.maxTokens' },
      startAt: { as: 'words', label: 'setup.automation.startAt' },
      alone: { as: 'yesNo', label: 'setup.automation.alone' },
    } satisfies PlacesOf<NonNullable<ChatSetup['options']>>,
  },
};

export const automationFields = (type: TriggerType): Places => ({
  name: 'own',
  flowId: 'own',
  modelId: 'own',
  personaId: 'own',
  behaviorSlotKey: 'own',
  prompt: 'own',
  given: { inside: GIVEN, isOffered: true },
  workFolder: 'own',
  tell: 'own',
  approvalPolicy: 'own',
  overlapStrategy: 'own',
  startRestriction: 'own',
  superExclusive: 'own',
  emergency: 'own',
  nonExclusiveBehavior: 'own',
  aiGate: 'own',
  trigger: { inside: TRIGGER_FIELDS[type] },
  enabled: { as: 'yesNo', label: 'setup.automation.enabled' },
  pausedUntil: { as: 'words', label: 'setup.automation.pausedUntil' },
  saveConversations: { as: 'yesNo', label: 'setup.automation.savesChats' },
  folder: { as: 'words', label: 'setup.folder' },
  favorite: { as: 'yesNo', label: 'setup.favorite' },
  id: 'kept',
  generationId: 'kept',
  startedBy: 'kept',
  createdAt: 'kept',
  updatedAt: 'kept',
  personaRetired: 'kept',
  personaArchived: 'kept',
} satisfies PlacesOf<PlannedExecution>);
