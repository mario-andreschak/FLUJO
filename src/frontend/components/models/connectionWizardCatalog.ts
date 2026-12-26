import { v4 as uuidv4 } from 'uuid';

import { pageWords } from '@/frontend/i18n/pageWords';
import { Model } from '@/shared/types';
import type { NormalizedModel } from '@/shared/types/model/response';
import {
  AZURE_OPENAI_DEFAULT_API_VERSION,
  ANTIGRAVITY_CLI_GUIDED_MODELS,
  getAntigravityCliModelLabel,
} from '@/shared/types/model/provider';
import { compareModelVersions, modelFamilyVersion, type ModelVersion } from '@/shared/types/model/modelGenerations';

export type GuidedConnectionKind =
  | 'anthropic'
  | 'openai'
  | 'openrouter-free'
  | 'requesty-free'
  | 'openrouter-paid'
  | 'requesty-paid'
  | 'azure'
  | 'claude-subscription'
  | 'codex-subscription'
  | 'antigravity-cli'
  | 'gemini-native'
  | 'ollama';

interface GuidedModelInput {
  kind: GuidedConnectionKind;
  apiKey?: string;
  ollamaModel?: string;
  ollamaUrl?: string;
  azureEndpoint?: string;
  azureDeployment?: string;
  azureApiVersion?: string;
  codexModels?: NormalizedModel[];
  antigravityModels?: NormalizedModel[];
  /** The technical names of the AIs the service itself offers. Its newest ones take the place of the ones known here. */
  offered?: readonly string[];
}

interface ModelTemplate {
  name: string;
  displayName: string;
  /** What it is good for. */
  goodFor?: 'everyday' | 'difficult' | 'strongest' | 'small' | 'free' | 'chooses' | 'here' | 'azure' | 'google';
  /** What the service says about it. */
  description?: string;
  provider: NonNullable<Model['provider']>;
  adapter: NonNullable<Model['adapter']>;
  baseUrl?: string;
  reasoningEffort?: Model['reasoningEffort'];
  supportsTools?: boolean;
}

type Offered = Pick<ModelTemplate, 'name' | 'displayName' | 'goodFor' | 'reasoningEffort'>;

const through = (connection: Pick<ModelTemplate, 'provider' | 'adapter' | 'baseUrl'>, offered: Offered[]): ModelTemplate[] =>
  offered.map(ai => ({ ...ai, ...connection, supportsTools: true }));

const openRouter = { provider: 'openrouter', adapter: 'openai-responses', baseUrl: 'https://openrouter.ai/api/v1' } as const;
const requesty = { provider: 'requesty', adapter: 'openai-responses', baseUrl: 'https://router.requesty.ai/v1' } as const;

/** The first AI of a connection answers from then on: the one for everyday work. */
const TEMPLATES: Record<Exclude<GuidedConnectionKind, 'ollama' | 'azure'>, ModelTemplate[]> = {
  anthropic: through({ provider: 'anthropic', adapter: 'anthropic' }, [
    {
      name: 'claude-sonnet-5-6',
      displayName: 'Claude Sonnet 5.6',
      goodFor: 'everyday',
      reasoningEffort: 'medium',
    },
    {
      name: 'claude-opus-5-6',
      displayName: 'Claude Opus 5.6',
      goodFor: 'difficult',
      reasoningEffort: 'high',
    },
    {
      name: 'claude-fable-5-2',
      displayName: 'Claude Fable 5.2',
      goodFor: 'strongest',
      reasoningEffort: 'medium',
    },
    {
      name: 'claude-haiku-5-5',
      displayName: 'Claude Haiku 5.5',
      goodFor: 'small',
    },
  ]),
  openai: through({ provider: 'openai', adapter: 'openai-responses', baseUrl: 'https://api.openai.com/v1' }, [
    {
      name: 'gpt-6.2-sol',
      displayName: 'GPT-6.2 Sol',
      goodFor: 'everyday',
      reasoningEffort: 'medium',
    },
    {
      name: 'gpt-6.3-astra',
      displayName: 'GPT-6.3 Astra',
      goodFor: 'strongest',
      reasoningEffort: 'high',
    },
    {
      name: 'gpt-6.1-terra',
      displayName: 'GPT-6.1 Terra',
      goodFor: 'small',
    },
  ]),
  'openrouter-free': through(openRouter, [
    {
      name: 'openrouter/free',
      displayName: 'OpenRouter Free',
      goodFor: 'free',
    },
  ]),
  'requesty-free': through(requesty, [
    {
      name: 'nvidia/nemotron-3-ultra-550b-a55b',
      displayName: 'Nemotron 3 Ultra via Requesty',
      goodFor: 'free',
    },
    {
      name: 'google/gemma-4-31b-it',
      displayName: 'Gemma 4 via Requesty',
      goodFor: 'free',
    },
  ]),
  'openrouter-paid': through(openRouter, [
    {
      name: 'openrouter/auto',
      displayName: 'OpenRouter Auto',
      goodFor: 'chooses',
    },
    {
      name: 'deepseek/deepseek-v4.1-flash',
      displayName: 'DeepSeek V4.1 Flash',
      goodFor: 'small',
    },
    {
      name: 'openai/gpt-6.2-sol',
      displayName: 'GPT-6.2 Sol via OpenRouter',
      goodFor: 'everyday',
      reasoningEffort: 'medium',
    },
  ]),
  'requesty-paid': through(requesty, [
    {
      name: 'deepseek/deepseek-v4.1-flash',
      displayName: 'DeepSeek V4.1 Flash via Requesty',
      goodFor: 'small',
    },
    {
      name: 'anthropic/claude-sonnet-5-6',
      displayName: 'Claude Sonnet 5.6 via Requesty',
      goodFor: 'everyday',
    },
    {
      name: 'openai/gpt-6.2-sol',
      displayName: 'GPT-6.2 Sol via Requesty',
      goodFor: 'everyday',
      reasoningEffort: 'medium',
    },
  ]),
  'claude-subscription': [
    {
      name: 'sonnet',
      displayName: 'Claude Sonnet',
      goodFor: 'everyday',
      provider: 'claude-subscription',
      adapter: 'claude-cli',
      reasoningEffort: 'medium',
      supportsTools: true,
    },
    {
      name: 'opus',
      displayName: 'Claude Opus',
      goodFor: 'difficult',
      provider: 'claude-subscription',
      adapter: 'claude-cli',
      reasoningEffort: 'high',
      supportsTools: true,
    },
    {
      name: 'fable',
      displayName: 'Claude Fable',
      goodFor: 'strongest',
      provider: 'claude-subscription',
      adapter: 'claude-cli',
      reasoningEffort: 'medium',
      supportsTools: true,
    },
    {
      name: 'haiku',
      displayName: 'Claude Haiku',
      goodFor: 'small',
      provider: 'claude-subscription',
      adapter: 'claude-cli',
      supportsTools: true,
    },
  ],
  'codex-subscription': [],
  'gemini-native': through({ provider: 'gemini', adapter: 'gemini' }, [
    {
      name: 'gemini-helium',
      displayName: 'Gemini Helium',
      goodFor: 'everyday',
    },
    {
      name: 'gemini-4-carbon',
      displayName: 'Gemini Carbon',
      goodFor: 'strongest',
    },
    {
      name: 'gemini-3.5-flash-lite',
      displayName: 'Gemini 3.5 Flash-Lite',
      goodFor: 'small',
    },
  ]),
  'antigravity-cli': ANTIGRAVITY_CLI_GUIDED_MODELS.map((name) => ({
    name,
    displayName: name === 'default' ? getAntigravityCliModelLabel(name) : `Antigravity ${getAntigravityCliModelLabel(name)}`,
    goodFor: 'google',
    provider: 'antigravity-cli' as const,
    adapter: 'antigravity-cli' as const,
    supportsTools: true,
  })),
};

/** `claude-haiku-4-5-20251001` and `claude-haiku-5-5` are the same AI in two versions. `gpt-6.2-sol-pro` is another one. */
const withoutVersion = (name: string) => name.replace(/[\d.]+/g, '').replace(/-+/g, '-').replace(/-$/, '');

const versionOf = (name: string): ModelVersion => {
  const version = modelFamilyVersion(name)?.version;
  return version && version !== 'newest' ? version : [];
};

/** The newest version of an AI a service offers, or nothing when it does not offer it any more. */
function newestOf(name: string, offered: readonly string[]): string | undefined {
  if (!versionOf(name).length) return offered.find(other => other === name);
  return offered
    .filter(other => versionOf(other).length && withoutVersion(other) === withoutVersion(name))
    .sort((left, right) => compareModelVersions(versionOf(right), versionOf(left)) || left.length - right.length)[0];
}

function titleIn(displayName: string, before: string, now: string): string {
  const [old, current] = [before, now].map(name => versionOf(name).join('.').replace(/\.0$/, ''));
  return displayName.replace(old, current);
}

/** The templates as the service offers them today. All of them when it says nothing about them. */
function asOffered(templates: ModelTemplate[], offered: readonly string[] = []): ModelTemplate[] {
  const today = templates.flatMap(template => {
    const name = newestOf(template.name, offered);
    return name ? [{ ...template, name, displayName: titleIn(template.displayName, template.name, name) }] : [];
  });
  return today.length ? today : templates;
}

/** Build the concrete FLUJO model records produced by a completed wizard path. */
export function buildGuidedModels(input: GuidedModelInput): Model[] {
  const apiKey = input.apiKey?.trim() ?? '';
  const templates: ModelTemplate[] = input.kind === 'azure'
    ? [
        {
          name: input.azureDeployment?.trim() || 'azure-deployment',
          displayName: input.azureDeployment?.trim()
            ? `Azure ${input.azureDeployment.trim()}`
            : 'Azure OpenAI',
          goodFor: 'azure',
          provider: 'azure',
          adapter: 'azure',
          baseUrl: input.azureEndpoint?.trim().replace(/\/+$/, '') || '',
          supportsTools: true,
        },
      ]
    : input.kind === 'ollama'
    ? [
        {
          name: input.ollamaModel?.trim() || 'llama3.2:3b',
          displayName: input.ollamaModel?.trim() || 'Llama 3.2',
          goodFor: 'here',
          provider: 'ollama',
          adapter: 'openai',
          baseUrl: `${(input.ollamaUrl || 'http://localhost:11434').replace(/\/+$/, '')}/v1`,
          supportsTools: true,
        },
      ]
    : input.kind === 'codex-subscription'
      ? (input.codexModels ?? []).map(model => ({
          name: model.id, displayName: model.name, description: model.description,
          provider: 'codex' as const, adapter: 'codex-cli' as const,
        }))
    : input.kind === 'antigravity-cli'
      ? [...TEMPLATES[input.kind], ...(input.antigravityModels ?? []).filter(model => model.id !== 'default').map(model => ({
        name: model.id, displayName: `Antigravity ${model.name}`, description: model.description,
        provider: 'antigravity-cli' as const, adapter: 'antigravity-cli' as const, supportsTools: true,
      }))]
      : asOffered(TEMPLATES[input.kind], input.offered);

  return templates.map((template) => ({
    id: uuidv4(),
    name: template.name,
    displayName: template.displayName,
    description: template.goodFor ? pageWords(`models.goodFor.${template.goodFor}`) : template.description ?? '',
    ApiKey: input.kind === 'ollama' ? 'ollama' : apiKey,
    baseUrl: template.baseUrl || '',
    provider: template.provider,
    adapter: template.adapter,
    ...(input.kind === 'antigravity-cli'
      ? { inputModalities: ['text'], visionInputCapability: 'unsupported' as const }
      : {}),
    ...(input.kind === 'azure'
      ? { azureApiVersion: input.azureApiVersion?.trim() || AZURE_OPENAI_DEFAULT_API_VERSION }
      : {}),
    promptTemplate: '',
    temperature: template.adapter === 'openai' || template.adapter === 'azure' || template.adapter === 'gemini'
      ? '0.0'
      : undefined,
    reasoningEffort: template.reasoningEffort,
    supportsTools: template.supportsTools,
  }));
}
