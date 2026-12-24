import type { useI18n } from '@/frontend/contexts/I18nContext';
import { isA2AModel } from '@/shared/a2aModels';
import { isFleetModel } from '@/shared/fleetModels';
import { keyDestinationName } from '@/shared/types/model/keyDestination';
import type { Model } from '@/shared/types/model';
import { resolveModelAdapter, type ModelProvider } from '@/shared/types/model/provider';
import { isOwnerCredentialBoundModel } from '@/shared/types/model/model';
import { nameOfModel } from './modelOrder';

type Words = Pick<ReturnType<typeof useI18n>, 't'>;

/** Where an AI runs and who pays for it, as far as its settings say. */
export type Connection =
  | { kind: 'order'; first?: Model; then?: Model }
  | { kind: 'machine'; name?: string }
  | { kind: 'agent' }
  | { kind: 'here' }
  | { kind: 'ownServer'; name: string }
  | { kind: 'plan'; plan: 'claude' | 'chatgpt' | 'google' }
  | { kind: 'key'; service: string; isMissing: boolean };

const SERVICES: Partial<Record<ModelProvider, string>> = {
  anthropic: 'Anthropic', azure: 'Azure', gemini: 'Google', litellm: 'LiteLLM', martllm: 'MartLLM',
  openrouter: 'OpenRouter', requesty: 'Requesty', xai: 'X.ai',
};

const THIS_COMPUTER = /^(?:localhost|127(?:\.\d+){3}|\[::1\]|0\.0\.0\.0|host\.docker\.internal)$/i;
const HOME_NETWORK = /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)|^[^.:]+$|\.(?:local|lan|home|internal)$/i;

const hostOf = (address?: string): string => address && URL.canParse(address) ? new URL(address).hostname : '';

export function connectionOf(model: Model, models: readonly Model[] = []): Connection {
  if (model.fallbackPolicy) {
    const [first, then] = model.fallbackPolicy.modelIds.map(id => models.find(item => item.id === id)).filter(item => item !== undefined);
    return { kind: 'order', first, then };
  }
  if (isFleetModel(model)) {
    const { offered, shownAs } = model.fleet ?? {};
    const name = offered && shownAs?.startsWith(`${offered} · `) ? shownAs.slice(offered.length + 3) : undefined;
    return { kind: 'machine', name };
  }
  if (isA2AModel(model)) return { kind: 'agent' };
  const hasKey = Boolean(model.ApiKey?.trim());
  const adapter = resolveModelAdapter(model.provider, model.adapter);
  if (adapter === 'claude-cli') return { kind: 'plan', plan: 'claude' };
  if (adapter === 'codex-cli' && !hasKey) return { kind: 'plan', plan: 'chatgpt' };
  if (adapter === 'antigravity-cli') return hasKey ? { kind: 'key', service: 'Google', isMissing: false } : { kind: 'plan', plan: 'google' };

  const host = hostOf(model.baseUrl);
  if (model.provider !== 'litellm') {
    if (THIS_COMPUTER.test(host)) return { kind: 'here' };
    if (host && HOME_NETWORK.test(host)) return { kind: 'ownServer', name: host };
    if (model.provider === 'ollama') return { kind: 'ownServer', name: host || 'Ollama' };
  }
  const named = model.provider && SERVICES[model.provider];
  const place = keyDestinationName(model);
  return {
    kind: 'key',
    service: named ?? (place === 'api.openai.com' ? 'OpenAI' : place),
    isMissing: !hasKey && !isOwnerCredentialBoundModel(model),
  };
}

/** The second line of a row: whose plan or key it uses, or where it runs. */
export function connectionLine(connection: Connection, { t }: Words): string {
  switch (connection.kind) {
    case 'order':
      if (!connection.first) return t('aiModels.line.orderEmpty');
      return connection.then
        ? t('aiModels.line.order', { first: nameOfModel(connection.first), then: nameOfModel(connection.then) })
        : t('aiModels.line.orderOne', { first: nameOfModel(connection.first) });
    case 'machine': return connection.name ? t('aiModels.line.machine', { name: connection.name }) : t('aiModels.line.otherMachine');
    case 'agent': return t('models.outside.provider');
    case 'here': return t('aiModels.line.here');
    case 'ownServer': return t('aiModels.line.ownServer', { name: connection.name });
    case 'plan': return t(`aiModels.line.plan.${connection.plan}`);
    case 'key': return t('aiModels.line.key', { service: connection.service });
  }
}
