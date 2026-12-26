import { DEFAULT_LOCALE, resolveLocale } from '@/frontend/i18n/locales';
import type { PhoneWords } from '@/backend/services/phones/whatToTell';

/** The words of a message in the language of the phone. The texts of the pages are only loaded when a phone needs them. */
export async function wordsFor(language: string): Promise<PhoneWords> {
  const { translate, translatePlural } = await import('@/frontend/i18n/messages');
  const locale = resolveLocale(language) ?? DEFAULT_LOCALE;
  return {
    state: {
      'needs-you': translate(locale, 'notifications.needsYou'),
      done: translate(locale, 'notifications.done'),
      failed: translate(locale, 'notifications.failed'),
    },
    several: (count) => translatePlural(locale, 'phone.message.several', count),
    trial: translate(locale, 'phone.message.trial'),
  };
}
