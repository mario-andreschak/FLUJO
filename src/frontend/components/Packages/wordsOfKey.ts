import type { TranslationKey } from '@/frontend/i18n';
import type { Translator } from '@/frontend/i18n/core';

const KEYS: Array<[RegExp, TranslationKey | undefined]> = [
  [/^API key for model "(.+)"$/, 'packages.key.ai'],
  [/^Secret "(.+?)" for MCP server "(.+)"$/, 'packages.key.app'],
  [/^Secret "(.+)" referenced by packaged content$/, 'packages.key.text'],
  [/^Global variable .+ required by this package$/, undefined],
];

/** What a key is for. FLUJO writes this into a package in English; what a person wrote stays as it is. */
export function wordsOfKey(description: string | undefined, t: Translator): string | undefined {
  for (const [pattern, words] of KEYS) {
    const found = description?.match(pattern);
    if (!found) continue;
    const [, key, name = key] = found;
    return words && t(words, { key, name });
  }
  return description;
}
