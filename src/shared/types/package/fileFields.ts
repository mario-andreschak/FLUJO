/**
 * What a package file does with each setting of an AI model, an agent and an automation. The compiler refuses a new
 * setting until somebody decides here, so that it can neither stop the saving of a file nor get lost unnoticed.
 */
import type { Flow } from '../flow/flow';
import type { Model } from '../model/model';
import type { PlannedExecution } from '../plannedExecution/plannedExecution';

/**
 * - `inside`: in the entry itself.
 * - `beside`: in `modelExtras`, because a FLUJO that does not know the setting refuses an entry with it, but passes
 *   over a part of the file it does not know. New settings go here.
 * - `stays`: not in the file. It is a key, or it only means something in the FLUJO that saved it.
 */
type Place = 'inside' | 'beside' | 'stays';

export const MODEL_IN_FILE = {
  id: 'inside',
  name: 'inside',
  displayName: 'inside',
  description: 'inside',
  baseUrl: 'inside',
  provider: 'inside',
  adapter: 'inside',
  promptTemplate: 'inside',
  reasoningSchema: 'inside',
  temperature: 'inside',
  reasoningEffort: 'inside',
  reasoningEffortOptions: 'inside',
  reasoningEffortWire: 'inside',
  thinkingLevel: 'inside',
  thinkingBudget: 'inside',
  serviceTier: 'inside',
  functionCallingSchema: 'inside',
  contextWindow: 'inside',
  supportsTools: 'inside',
  supportedParameters: 'inside',
  inputModalities: 'inside',
  outputModalities: 'inside',
  visionInputCapability: 'inside',
  maxTurns: 'inside',
  maxTokens: 'inside',
  compactionThreshold: 'inside',
  compactionThresholdPercent: 'inside',
  folder: 'inside',
  favorite: 'inside',
  passedOnTo: 'beside',
  azureApiVersion: 'beside',
  standInId: 'beside',
  fallbackPolicy: 'beside',
  ApiKey: 'stays',
  keyRefused: 'stays',
  apiName: 'stays',
  guidance: 'stays',
  ownerCredentialBinding: 'stays',
  fleet: 'stays',
  a2a: 'stays',
} as const satisfies Record<keyof Required<Model>, Place>;

export const AGENT_IN_FILE = {
  id: 'inside',
  name: 'inside',
  description: 'inside',
  folder: 'inside',
  favorite: 'inside',
  allowedModels: 'inside',
  nodes: 'inside',
  edges: 'inside',
  input: 'inside',
  createdAt: 'inside',
  updatedAt: 'inside',
  apiName: 'stays',
  behaviorRules: 'stays',
  personaOwnership: 'stays',
  executionDependencies: 'stays',
  inCopy: 'stays',
} as const satisfies Record<keyof Required<Flow>, Place>;

export const AUTOMATION_IN_FILE = {
  id: 'inside',
  name: 'inside',
  folder: 'inside',
  favorite: 'inside',
  enabled: 'inside',
  flowId: 'inside',
  modelId: 'inside',
  prompt: 'inside',
  given: 'inside',
  tell: 'inside',
  saveConversations: 'inside',
  approvalPolicy: 'inside',
  overlapStrategy: 'inside',
  startRestriction: 'inside',
  superExclusive: 'inside',
  emergency: 'inside',
  nonExclusiveBehavior: 'inside',
  aiGate: 'inside',
  trigger: 'inside',
  createdAt: 'inside',
  updatedAt: 'inside',
  workFolder: 'stays',
  generationId: 'stays',
  startedBy: 'stays',
  pausedUntil: 'stays',
  personaId: 'stays',
  personaRetired: 'stays',
  personaArchived: 'stays',
  behaviorSlotKey: 'stays',
} as const satisfies Record<keyof Required<PlannedExecution>, Place>;

type FieldsAt<Rules, Where extends Place> = { [Name in keyof Rules]: Rules[Name] extends Where ? Name : never }[keyof Rules];

/** The settings of `item` that go to `place`. One that is not listed, from a file of another version, stays behind. */
export function settingsAt<Item extends object, Rules extends Partial<Record<keyof Item, Place>>, Where extends Place>(
  item: Item, rules: Rules, place: Where,
): Pick<Item, FieldsAt<Rules, Where> & keyof Item> {
  return Object.fromEntries(
    Object.entries(item).filter(([name, value]) => value !== undefined && (rules as Record<string, Place>)[name] === place),
  ) as Pick<Item, FieldsAt<Rules, Where> & keyof Item>;
}

export type PackagedModelExtras = Pick<Model, FieldsAt<typeof MODEL_IN_FILE, 'beside'>>;
