import type { MachineChangeValue, MachineChangeView } from '@/shared/types/fleet';
import type { I18nContextValue } from '@/frontend/contexts/I18nContext';
import type { Translator } from '@/frontend/i18n/core';
import type { TranslationKey } from '@/frontend/i18n/messages';
import { serverNow } from '@/frontend/services/serverClock';

type FormatNearTime = I18nContextValue['formatNearTime'];

const FIELD_KEYS: Readonly<Record<string, TranslationKey>> = {
  name: 'machineChange.field.name', displayName: 'machineChange.field.name', shownName: 'machineChange.field.name', label: 'machineChange.field.name',
  description: 'machineChange.field.description', step: 'machineChange.field.step', connections: 'machineChange.field.connections',
  promptTemplate: 'machineChange.field.instructions', prompt: 'machineChange.field.instructions', mission: 'machineChange.field.mission',
  boundModel: 'machineChange.field.model', modelId: 'machineChange.field.model', subflowId: 'machineChange.field.helper',
  boundServer: 'machineChange.field.app', enabledTools: 'machineChange.field.tools', apps: 'machineChange.field.apps', memoryRefs: 'machineChange.field.inMind',
  ApiKey: 'machineChange.field.key', baseUrl: 'machineChange.field.address', serverUrl: 'machineChange.field.address', url: 'machineChange.field.address',
  provider: 'machineChange.field.provider', temperature: 'machineChange.field.temperature', contextWindow: 'machineChange.field.contextWindow',
  command: 'machineChange.field.command', args: 'machineChange.field.arguments', rootPath: 'machineChange.field.folder',
  disabled: 'machineChange.field.off', folder: 'machineChange.field.folder',
  value: 'machineChange.field.value',
  maxTurns: 'agentEdit.maxTurns',
  maxTokens: 'agentEdit.maxTokens',
  requireApprovalForWrites: 'agentEdit.askFirst',
  allowQuestion: 'agentEdit.mayAsk',
  enableTodoTool: 'agentEdit.checklist',
  toolLoading: 'agentEdit.toolLoading',
  codeMode: 'agentEdit.scripts',
  toolResultLimit: 'agentEdit.resultSize',
  isolatedPrompt: 'agentEdit.input.ownText',
  allowCallerPrompt: 'agentEdit.input.callerMay',
  toolTimeout: 'agentEdit.app.timeout',
  toolParameterPresets: 'agentEdit.app.presets',
  rules: 'agentEdit.fixed.rules',
  decisionVariable: 'agentEdit.fixed.decision',
  injectOnce: 'agentEdit.fixed.once',
  outputTemplate: 'agentEdit.fixed.output',
  sessionScope: 'agentEdit.helper.memory',
  sessionKey: 'agentEdit.helper.key',
  sessionInputMode: 'agentEdit.helper.earlier',
  sessionTurnCap: 'agentEdit.helper.turns',
  concurrencyLimit: 'agentEdit.helper.atOnce',
  spawnBriefs: 'agentStep.jobs.written',
  mapOverList: 'agentStep.jobs.each',
  itemSplit: 'agentStep.jobs.split',
  parallelSubflowIds: 'agentStep.several.which',
  parallelSubflowIdsVar: 'agentStep.several.saved',
  errorStrategy: 'agentStep.fails',
  joinSeparator: 'agentStep.between',
  saveConversation: 'agentEdit.helper.saves',
  excludeModelPrompt: 'agentEdit.parts.model',
  excludeStartNodePrompt: 'agentEdit.parts.start',
  systemPromptPolicy: 'agentEdit.parts.fresh',
  timeoutMinutes: 'flows.human.waitFor',
  mode: 'flows.human.modeLabel',
  fields: 'flows.human.fieldsTitle',
  captureVariable: 'agentEdit.saved.title',
  captureResource: 'agentEdit.saved.title',
  captureKv: 'agentEdit.saved.title',
  outputVariable: 'agentEdit.saved.title',
  payloadTemplate: 'agentEdit.signal.text',
  ultracode: 'agentEdit.workflows',
  onReject: 'flows.human.onReject',
  inputMode: 'agentEdit.input',
  outputMode: 'agentEdit.output',
};
const VALUE_KEYS: Readonly<Record<string, Readonly<Record<string, TranslationKey>>>> = {
  inputMode: { 'full-history': 'agentStep.gets.all', 'latest-message': 'agentStep.gets.latest', isolated: 'agentStep.gets.own' },
  outputMode: { 'full-conversation': 'agentStep.passes.all', 'latest-message': 'agentStep.passes.answer', steps: 'agentStep.passes.all', 'final-only': 'agentStep.passes.answer' },
  mode: { approval: 'flows.human.mode.approval', input: 'flows.human.mode.input', edit: 'flows.human.mode.edit' },
};
const WRAPPERS: ReadonlySet<string> = new Set(['properties', 'value']);

/** A field in plain words where FLUJO has some, otherwise its own name ("maxTurns" becomes "Max turns"). */
export function fieldName(field: string, t: Translator): string {
  const parts = field.split('.').filter((part, index, all) => !WRAPPERS.has(part) || all.length === 1);
  const last = parts.at(-1) ?? field;
  if (parts.length > 1 && (parts[0] === 'env' || parts[0] === 'headers')) return parts.slice(1).join('.');
  if (parts[0] === 'memory') return t('machineChange.field.memory');
  const key = Object.hasOwn(FIELD_KEYS, last) ? FIELD_KEYS[last] : undefined;
  if (key) return t(key);
  const words = last.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function valueText(value: string | null, t: Translator, field = ''): string {
  if (value === null || value === '') return t('machineChange.empty');
  const words = VALUE_KEYS[field.split('.').at(-1) ?? '']?.[value];
  if (words) return t(words);
  if (value === 'true') return t('common.yes');
  return value === 'false' ? t('common.no') : value;
}

/** Two long texts without the lines they share at the start and the end, so the difference is not lost in them. */
export function differingLines(value: MachineChangeValue): Pick<MachineChangeValue, 'before' | 'after'> {
  if (!value.before || !value.after) return value;
  const [before, after] = [value.before.split('\n'), value.after.split('\n')];
  const shorter = Math.min(before.length, after.length);
  let start = 0;
  while (start < shorter && before[start] === after[start]) start += 1;
  let end = 0;
  while (end < shorter - start && before.at(-1 - end) === after.at(-1 - end)) end += 1;
  const cut = (lines: string[]) => [...(start ? ['…'] : []), ...lines.slice(start, lines.length - end), ...(end ? ['…'] : [])].join('\n');
  return { before: cut(before), after: cut(after) };
}

/** The time alone for today, with the date before that. */
export function changeTime(at: number, formatNearTime: FormatNearTime): string {
  return formatNearTime(at, { now: serverNow() });
}

/** "Changed by Studio PC, 10:42". */
export function changeLine(change: MachineChangeView, t: Translator, formatNearTime: FormatNearTime): string {
  const last = change.by.at(-1);
  if (!last) return '';
  const line = t(`machineChange.${change.what}`, { name: last.name, when: changeTime(last.at, formatNearTime) });
  return change.goesOn ? t('machineChange.stillAtWork', { line }) : line;
}
