import type { Translator } from '@/frontend/i18n/core';
import type { TranslationKey } from '@/frontend/i18n/messages';

const WORDS: Record<string, TranslationKey> = {
  'API key': 'fleet.secret.apiKey',
  'Sign-in': 'fleet.secret.signIn',
  'OAuth client secret': 'fleet.secret.clientSecret',
  'User name and password inside the address': 'fleet.secret.inAddress',
  'Sign-in of the model (it belongs to another account)': 'fleet.secret.modelSignIn',
  'Sign-in of the tool server (sign in again on that machine)': 'fleet.secret.appSignIn',
};
const NAMED: Array<[string, TranslationKey]> = [
  ['Environment variable ', 'fleet.secret.variable'], ['Start-up environment variable ', 'fleet.secret.startVariable'], ['Header ', 'fleet.secret.header'],
];

/** What a copy calls a key, a password or a sign-in (`copyShape.ts`), in the person's language. */
export function secretWords(secret: string, t: Translator): string {
  if (WORDS[secret]) return t(WORDS[secret]);
  const named = NAMED.find(([label]) => secret.startsWith(label));
  return named ? t(named[1], { name: secret.slice(named[0].length) }) : secret;
}
