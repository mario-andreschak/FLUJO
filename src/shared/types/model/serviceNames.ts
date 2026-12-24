import { getProviderProfileById, isModelProvider, type ModelProvider } from './provider';

/** What people call the service behind an AI model, whichever way FLUJO talks to it. */
const SERVICE_NAMES: Record<ModelProvider, string> = {
  openai: 'OpenAI', azure: 'Azure', openrouter: 'OpenRouter', requesty: 'Requesty', martllm: 'MartLLM',
  anthropic: 'Anthropic', gemini: 'Google', mistral: 'Mistral', xai: 'X.ai', ollama: 'Ollama', litellm: 'LiteLLM',
  'claude-subscription': 'Claude', codex: 'ChatGPT', 'antigravity-cli': 'Antigravity', fleet: 'Fleet', a2a: 'Outside agent',
};

/** `id` is a provider, or the way FLUJO talks to it where a model names no provider. */
export function serviceNameOf(id: string): string | undefined {
  const provider = isModelProvider(id) ? id : getProviderProfileById(id)?.provider;
  return provider && SERVICE_NAMES[provider];
}
