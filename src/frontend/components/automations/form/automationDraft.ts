import defaults from 'lodash/defaults';
import isEqual from 'lodash/isEqual';
import isNil from 'lodash/isNil';
import mapValues from 'lodash/mapValues';
import omit from 'lodash/omit';
import omitBy from 'lodash/omitBy';
import pickBy from 'lodash/pickBy';
import { v4 as uuid } from 'uuid';
import { rhythmOf } from '@/utils/shared/cron';
import { nextStart } from '@/utils/shared/timetable';
import type { PlannedExecutionInput, PlannedExecutionPatch } from '@/frontend/services/plannedExecutions';
import {
  automationAiGate,
  mcpEventSource,
  POLICY_OF_LEVEL,
  tellOf,
  validateAutomationAiGate,
  withoutLegacyAiGate,
  type AutomationAiGate,
  type AutomationTell,
  type OverlapStrategy,
  type PlannedExecution,
  type StartRestriction,
  type TriggerConfig,
  type TriggerType,
} from '@/shared/types/plannedExecution';
import type { NewChat } from '@/shared/types/chatPage';
import { ownTimeZone } from '@/utils/shared/timeZone';

/** What a person fills in, before it is an automation. */
export interface AutomationDraft {
  /** Empty while the name comes from the content. */
  name: string;
  trigger: TriggerConfig;
  condition: AutomationAiGate | null;
  /** An agent with memory works with the agent of the chosen skill, so it sets this too. */
  flowId: string;
  personaId?: string;
  behaviorSlotKey?: string;
  /** An AI that works without an agent. */
  modelId?: string;
  given?: PlannedExecution['given'];
  workFolder?: string | null;
  prompt: string;
  tell: AutomationTell;
  approvalPolicy: NonNullable<PlannedExecution['approvalPolicy']>;
  overlapStrategy: OverlapStrategy;
  startRestriction: StartRestriction;
  superExclusive: boolean;
  emergency: boolean;
  nonExclusiveBehavior: NonNullable<PlannedExecution['nonExclusiveBehavior']>;
  /** Changed fields the form has no words of its own for. `undefined` takes one out. */
  others?: Readonly<Record<string, unknown>>;
}

export const START_TYPES = ['schedule', 'file-watch', 'mcp-event', 'mcp-poll', 'url-watch', 'flow-event', 'webhook'] as const satisfies readonly TriggerType[];

const isStart = (value: unknown): value is TriggerConfig =>
  typeof value === 'object' && value !== null && 'type' in value && START_TYPES.some(type => type === value.type);

/** On the clock of the person who makes it, wherever the computer of FLUJO stands. */
export function newStart(type: TriggerType): TriggerConfig {
  const timezone = ownTimeZone();
  switch (type) {
    case 'schedule': return { type, cron: '0 9 * * *', timezone };
    case 'webhook': return { type, token: uuid() };
    case 'file-watch': return { type, path: '', events: ['add', 'change'] };
    case 'mcp-poll': return { type, serverName: '', toolName: '', args: {}, cron: '*/5 * * * *', timezone, evaluate: { mode: 'on-change' } };
    // FLUJO makes the secret when it saves.
    case 'mcp-event': return { type, serverName: '', eventName: '', arguments: {}, secret: '' };
    case 'url-watch': return { type, url: '', cron: '*/15 * * * *', timezone };
    case 'flow-event': return { type, source: { flowId: '' }, on: ['completed'] };
  }
}

export function draftOf(execution?: PlannedExecution): AutomationDraft {
  const { overlapStrategy = 'queue', startRestriction, superExclusive = false, emergency = false } = execution ?? {};
  return {
    name: execution?.name ?? '',
    trigger: withoutLegacyAiGate(execution?.trigger ?? newStart('schedule')),
    condition: execution ? automationAiGate(execution) : null,
    flowId: execution?.flowId ?? '',
    personaId: execution?.personaId,
    behaviorSlotKey: execution?.behaviorSlotKey,
    modelId: execution?.modelId,
    given: execution?.given,
    workFolder: execution?.workFolder,
    prompt: execution?.prompt ?? '',
    tell: execution ? tellOf(execution) : 'always',
    approvalPolicy: execution?.approvalPolicy ?? 'auto',
    // "Only one at a time" says the same as every overlap rule except side by side.
    overlapStrategy: startRestriction === 'singleton' && overlapStrategy === 'parallel' ? 'queue' : overlapStrategy,
    startRestriction: startRestriction === 'exclusive' ? 'exclusive' : 'unrestricted',
    superExclusive,
    emergency,
    nonExclusiveBehavior: execution?.nonExclusiveBehavior ?? 'queue',
  };
}

/** A new one works in the folder a new chat begins with, and asks when that one does. */
export function newDraft({ folder, level }: NewChat): AutomationDraft {
  return { ...draftOf(), workFolder: folder?.path ?? null, approvalPolicy: POLICY_OF_LEVEL[level] };
}

/** The same work under its own name, with its own address and secrets. */
export function copyOf(execution: PlannedExecution, name: string): AutomationDraft {
  const draft = draftOf(execution);
  const { trigger } = draft;
  const own = trigger.type === 'webhook' ? { ...trigger, token: uuid() } : trigger.type === 'mcp-event' ? { ...trigger, secret: '' } : trigger;
  return { ...draft, name, trigger: own };
}

const NAME_LENGTH = 60;

/** The beginning of the message, or the agent, so nobody has to think of a name. */
export function suggestedName({ prompt }: AutomationDraft, agent: string | undefined): string {
  const [line = ''] = prompt.trim().split(/[\r\n]|(?<=[.!?。！？])\s?/, 1);
  if (!line) return agent ?? '';
  if (line.length <= NAME_LENGTH) return line.replace(/[.。]$/, '');
  const cut = line.slice(0, NAME_LENGTH);
  return `${cut.slice(0, cut.lastIndexOf(' ') > 0 ? cut.lastIndexOf(' ') : NAME_LENGTH)}…`;
}

export type MissingInStart = 'folder' | 'fileEvents' | 'app' | 'tool' | 'event' | 'website' | 'otherAgent' | 'signal' | 'ends' | 'time';
export type Missing = MissingInStart | 'agent' | 'condition' | 'checker';

/** What the start itself still needs. */
export function missingInStart(trigger: TriggerConfig): MissingInStart | undefined {
  switch (trigger.type) {
    case 'webhook': return undefined;
    case 'schedule': return trigger.cron.trim() ? undefined : 'time';
    case 'file-watch': return !trigger.path.trim() ? 'folder' : trigger.events.length ? undefined : 'fileEvents';
    case 'mcp-poll': return !trigger.serverName ? 'app' : trigger.toolName ? undefined : 'tool';
    case 'mcp-event': return !trigger.serverName ? 'app' : mcpEventSource(trigger) === 'claude-channel' || trigger.eventName ? undefined : 'event';
    case 'url-watch': return /^https?:/i.test(trigger.url) && URL.canParse(trigger.url) ? undefined : 'website';
    case 'flow-event': {
      const { source, on } = trigger;
      if (source.topic !== undefined) return source.topic.trim() ? undefined : 'signal';
      if (![source.executionId, source.flowId, source.flowName, source.personaId].some(id => id?.trim())) return 'otherAgent';
      return on?.length ? undefined : 'ends';
    }
  }
}

/** A date that is over by now, so it would never start. One that was saved like that may keep it while the rest is changed. */
export function isOver({ trigger }: AutomationDraft, now: Date, saved?: PlannedExecution): boolean {
  if (trigger.type !== 'schedule' || rhythmOf(trigger.cron)?.every !== 'once') return false;
  if (saved?.trigger.type === 'schedule' && saved.trigger.cron === trigger.cron && saved.trigger.timezone === trigger.timezone) return false;
  return nextStart(trigger)(now) === null;
}

/** The first thing FLUJO still needs to know. */
export function missingIn({ trigger, condition, flowId, modelId }: AutomationDraft): Missing | undefined {
  const start = missingInStart(trigger);
  if (start) return start;
  if (!flowId && !modelId) return 'agent';
  if (!validateAutomationAiGate(condition)) return undefined;
  return condition?.condition.trim() ? 'checker' : 'condition';
}

/** What a copy does not take over as it is: what FLUJO gives each automation itself, and what the draft says in its own words. */
const NOT_COPIED = [
  'id', 'generationId', 'createdAt', 'updatedAt', 'startedBy', 'personaRetired', 'personaArchived',
  'personaId', 'behaviorSlotKey',
] as const satisfies readonly (keyof PlannedExecution)[];

/** A copy also has what the form does not show, such as its folder, and being switched off. */
export function inputOf({ condition, personaId, behaviorSlotKey, others, ...draft }: AutomationDraft, name: string, copied?: PlannedExecution): PlannedExecutionInput {
  return {
    enabled: true,
    ...(copied && omit(copied, NOT_COPIED)),
    ...draft,
    name,
    aiGate: condition,
    ...others,
    ...(personaId ? { personaId, ...(behaviorSlotKey ? { behaviorSlotKey } : {}) } : {}),
  };
}

/** Says also what is no longer there, because a change leaves out what it does not name. */
export function patchOf({ condition, personaId, behaviorSlotKey, modelId, given, others, ...draft }: AutomationDraft, name: string): PlannedExecutionPatch {
  return { ...mapValues(others, value => value ?? null), ...draft, name, modelId: modelId ?? null, given: given ?? null, aiGate: condition, personaId: personaId ?? null, behaviorSlotKey: (personaId && behaviorSlotKey) || null };
}

/** Only what differs from what is saved, so what somebody else changed meanwhile stays. */
export function changesOf(draft: AutomationDraft, name: string, before: PlannedExecution): PlannedExecutionPatch {
  const known: Partial<Record<string, unknown>> = { ...defaults({}, before, patchOf(draftOf(), before.name)) };
  return pickBy(patchOf(draft, name), (value, key) => !isEqual(value, known[key]));
}

/** The automation as its file would hold it with what is filled in now. */
export function savedAs(draft: AutomationDraft, name: string, before?: PlannedExecution): object {
  return omitBy({ ...before, ...patchOf(draft, name) }, isNil);
}

/** What changes in the form when fields of the file change. */
export function withSavedFields(draft: AutomationDraft, { aiGate, ...changes }: Readonly<Record<string, unknown>>): Partial<AutomationDraft> {
  const fresh: Partial<Record<string, unknown>> = { ...draftOf() };
  const isOfForm = (_value: unknown, field: string) => field in fresh;
  const { trigger, ...ofForm } = pickBy(changes, isOfForm);
  return {
    ...mapValues(ofForm, (value, field) => value ?? fresh[field]),
    ...(isStart(trigger) ? { trigger } : {}),
    ...(aiGate === undefined ? {} : { condition: aiGate as AutomationAiGate }),
    others: { ...draft.others, ...omitBy(changes, isOfForm) },
  };
}
