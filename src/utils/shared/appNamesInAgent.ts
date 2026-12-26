// An agent knows its apps by name: in its steps, in calls written into a step and in its texts.
import type { Flow } from '@/shared/types/flow';
import { isRecord } from '@/shared/utils/records';
import { encodeBindingPill } from './mcpBinding';
import { encodeDynamicReference, findPromptRefs, parseDynamicReference, type PromptRefMatch } from './promptRefs';

type NameNow = (name: string) => string;

/** A name with `__` or `}` in it cannot stand in a reference; the old one stays and still leads to the app. */
const fitsInReference = (name: string) => !/__|\}/.test(name);

function referenceNow({ kind, server, name, fullMatch }: PromptRefMatch, nameNow: NameNow): string {
  if (kind === 'tool' || kind === 'resource') {
    const now = nameNow(server);
    return now !== server && fitsInReference(now) ? encodeBindingPill(kind, now, name) : fullMatch;
  }
  const mention = kind === 'mention' ? parseDynamicReference(fullMatch) : null;
  if (mention?.kind !== 'app' || !mention.target) return fullMatch;
  const now = nameNow(mention.target);
  return now === mention.target ? fullMatch : encodeDynamicReference('app', now, mention.field);
}

function textNow(text: string, nameNow: NameNow): string {
  if (!/\$\{|@app\[/.test(text)) return text;
  let result = '';
  let end = 0;
  for (const reference of findPromptRefs(text)) {
    result += text.slice(end, reference.index) + referenceNow(reference, nameNow);
    end = reference.index + reference.fullMatch.length;
  }
  return result + text.slice(end);
}

function valueNow(value: unknown, nameNow: NameNow, field?: string): unknown {
  if (typeof value === 'string') return field === 'boundServer' || field === 'serverName' ? nameNow(value) : textNow(value, nameNow);
  if (Array.isArray(value)) return value.map((entry) => valueNow(entry, nameNow));
  if (isRecord(value)) return Object.fromEntries(Object.entries(value).map(([name, entry]) => [name, valueNow(entry, nameNow, name)]));
  return value;
}

/** The settings of a step with other names for its apps. */
export const settingsWithAppNames = <Settings>(settings: Settings, names: ReadonlyMap<string, string>): Settings =>
  valueNow(settings, (name) => names.get(name) ?? name) as Settings;

/** The apps that settings of a step name, each as often as they do. */
export function appsNamedInSettings(settings: unknown): string[] {
  const names: string[] = [];
  valueNow(settings, (name) => {
    if (name) names.push(name);
    return name;
  });
  return names;
}

export const appsNamedInAgent = ({ nodes }: Flow): string[] => nodes.flatMap(({ data }) => appsNamedInSettings(data?.properties));

/** The agent with other names for its apps. */
export const agentWithAppNames = (agent: Flow, names: ReadonlyMap<string, string>): Flow => ({
  ...agent,
  nodes: agent.nodes.map((node) => node.data?.properties
    ? { ...node, data: { ...node.data, properties: settingsWithAppNames(node.data.properties, names) } }
    : node),
});
