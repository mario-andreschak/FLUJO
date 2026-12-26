import type { useI18n } from '@/frontend/contexts/I18nContext';
import type { Translator } from '@/frontend/i18n/core';
import { shownServerName } from '@/frontend/utils/shownServerName';
import type { FlowNode, NodeType } from '@/shared/types/flow';
import { readPrompt } from '@/utils/shared/handoffPrompt';

export type StepData = FlowNode['data'];
export type Words = Pick<ReturnType<typeof useI18n>, 't' | 'formatList'>;

const KINDS = ['process', 'human', 'subflow', 'static', 'signal', 'start', 'finish', 'mcp', 'resource', 'trigger'] as const;
type Kind = typeof KINDS[number];

/** Names FLUJO gave steps nobody has named. They are shown in the words of the person. */
const GIVEN_NAMES = new Map<string, Kind>([
  ['Process Node', 'process'], ['Human step', 'human'], ['Subflow Node', 'subflow'], ['Static Node', 'static'], ['Signal Node', 'signal'], ['Start Node', 'start'], ['Start', 'start'],
  ['Finish Node', 'finish'], ['Finish', 'finish'], ['MCP Node', 'mcp'], ['Resource Node', 'resource'], ['Trigger Node', 'trigger'],
]);

const kindOf = (type: string): Kind => KINDS.find(kind => kind === type) ?? 'process';

export const kindName = (type: NodeType | string, t: Translator) => t(`agentEdit.kind.${kindOf(type)}`);

const textOf = (value: unknown): string => typeof value === 'string' ? value : '';
const firstLineOf = (text: string): string => text.split('\n').map(line => line.replace(/\s+/g, ' ').trim()).find(Boolean) ?? '';
const listOf = (value: unknown): unknown[] => Array.isArray(value) ? value : [];

export type NamedApps = ReadonlyArray<{ name: string; shownName?: string }>;

/** An app is called what the list of apps calls it today, unless a person named the step. */
const nameOfApp = ({ data: { type, properties = {} } }: Pick<FlowNode, 'data'>, apps?: NamedApps): string => (
  type === 'mcp' && !properties.nameIsCustom && typeof properties.boundServer === 'string'
    && apps?.some(({ name }) => name === properties.boundServer) ? shownServerName(apps, properties.boundServer) : ''
);

const ownName = ({ data }: Pick<FlowNode, 'data'>) => {
  const name = textOf(data.label).trim();
  return GIVEN_NAMES.has(name) ? '' : name;
};

export const stepName = (step: Pick<FlowNode, 'data'>, t: Translator, apps: NamedApps | undefined): string =>
  nameOfApp(step, apps) || ownName(step) || kindName(step.data.type, t);

/** The name a step was saved under, as it is shown to a person. */
export function shownName(saved: string, t: Translator, apps: NamedApps | undefined): string {
  const given = GIVEN_NAMES.get(saved);
  if (given) return kindName(given, t);
  return apps?.some(({ name }) => name === saved) ? shownServerName(apps, saved) : saved;
}

export const hasOwnName = (step: Pick<FlowNode, 'data'>) => ownName(step) !== '';

/** What a person wrote or chose for a step, as one line. */
function wordsOf({ type, properties = {} }: StepData, agentNames: ReadonlyMap<string, string>, { t, formatList }: Words): string {
  switch (type) {
    case 'human': return textOf(properties.prompt);
    case 'signal': return textOf(properties.topic);
    case 'resource': return textOf(properties.uri) || textOf(properties.runName);
    case 'subflow': return formatList([properties.subflowId, ...listOf(properties.parallelSubflowIds)].flatMap(id => agentNames.get(textOf(id)) ?? []));
    case 'mcp': return Array.isArray(properties.enabledTools) ? formatList(properties.enabledTools.map(textOf).filter(Boolean)) : t('agentEdit.app.allTools');
    case 'static': {
      const first = listOf(properties.entries).find(entry => typeof entry === 'object' && entry !== null) as { content?: unknown; toolName?: unknown; text?: unknown } | undefined;
      return textOf(first?.content) || textOf(first?.toolName) || textOf(first?.text);
    }
    default: return readPrompt(properties.promptTemplate).text;
  }
}

/** One line that says what a step does, from the step alone. */
export function aboutStep(data: StepData, agentNames: ReadonlyMap<string, string>, words: Words): string {
  return firstLineOf(textOf(data.description)) || firstLineOf(wordsOf(data, agentNames, words)) || (hasOwnName({ data }) ? kindName(data.type, words.t) : '');
}
