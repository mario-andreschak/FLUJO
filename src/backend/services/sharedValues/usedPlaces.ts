import type { MCPServerConfig } from '@/shared/types/mcp';
import type { Model } from '@/shared/types/model';
import type { ValuePlace } from '@/shared/types/valuePlaces';
import { ownMcpStringValue } from '@/utils/mcp/connectionData';
import { decryptWithPassword } from '@/utils/encryption/secure';
import type { SharedValues } from '@/backend/utils/resolveGlobalVars';
import { placeOfAgent, placeOfApp, placeOfModel, placeOfSignIn } from './places';

/** A text and where it goes when it is used. */
export interface PlacedText {
  text: string;
  place: ValuePlace;
}

/** Everything saved that may name a shared value. */
export interface SavedThings {
  apps?: readonly MCPServerConfig[];
  models?: readonly Model[];
  agents?: readonly { name: string; url: string; authToken?: string }[];
  /** Keys on their way to somewhere, not saved yet. */
  keys?: readonly PlacedText[];
  /** Agents, automations and what a Persona may use: they name an app and what it gets. */
  others?: readonly unknown[];
}

const APP_FIELDS = ['boundServer', 'mcpServerName', 'serverName'] as const;

function* textsIn(value: unknown): Generator<string> {
  if (typeof value === 'string') yield value;
  else if (value && typeof value === 'object') for (const part of Object.values(value)) yield* textsIn(part);
}

function* textsForApps(value: unknown, places: ReadonlyMap<string, ValuePlace>, around?: ValuePlace): Generator<PlacedText> {
  if (typeof value === 'string') {
    if (around) yield { text: value, place: around };
  } else if (value && typeof value === 'object') {
    const named = APP_FIELDS.map(field => (value as Record<string, unknown>)[field]).find(name => typeof name === 'string');
    const place = (typeof named === 'string' && places.get(named)) || around;
    for (const part of Object.values(value)) yield* textsForApps(part, places, place);
  }
}

/** Every text in these saved things with the place it goes to. `allApps` finds the apps that agents and automations name. */
export function placedTexts({ apps = [], models = [], agents = [], keys = [], others = [] }: SavedThings, allApps: readonly MCPServerConfig[]): PlacedText[] {
  const places = new Map(allApps.map(app => [app.name, placeOfApp(app)]));
  return [
    ...apps.flatMap(app => {
      const { oauthClientSecret, ...rest } = app as MCPServerConfig & { oauthClientSecret?: unknown };
      const secret = ownMcpStringValue(oauthClientSecret);
      return [
        ...[...textsIn(rest)].map(text => ({ text, place: placeOfApp(app) })),
        ...(secret && 'serverUrl' in app ? [{ text: secret, place: placeOfSignIn(app) }] : []),
      ];
    }),
    ...models.map(model => ({ text: model.ApiKey ?? '', place: placeOfModel(model) })),
    ...agents.map(agent => ({ text: agent.authToken ?? '', place: placeOfAgent(agent) })),
    ...keys,
    ...[...textsForApps(others, places)],
  ];
}

const REFERENCE = /\$\{global:([^}]+)\}/g;

async function openText(text: string): Promise<string> {
  return text.startsWith('encrypted:') ? await decryptWithPassword(text.slice('encrypted:'.length)).catch(() => null) ?? '' : text;
}

/** The secret shared values a text brings along, also through other shared values. */
export async function secretsIn(text: string, values: SharedValues): Promise<Set<string>> {
  const seen = new Set<string>();
  const secrets = new Set<string>();
  const waiting = [text];
  for (const next of waiting) {
    for (const [, name] of (await openText(next)).matchAll(REFERENCE)) {
      if (seen.has(name) || !Object.hasOwn(values, name)) continue;
      seen.add(name);
      const saved = values[name];
      const value = typeof saved === 'string' ? saved : saved.value;
      if ((typeof saved !== 'string' && saved.metadata.isSecret) || value.startsWith('encrypted')) secrets.add(name);
      waiting.push(value);
    }
  }
  return secrets;
}
