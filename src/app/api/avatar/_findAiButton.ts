import { DEFAULT_LOCALE, resolveLocale } from '@/frontend/i18n/locales';

/** What the button that looks for an AI is called, in the language somebody speaks. */
export async function findAiButton(locale: unknown): Promise<string> {
  const { translate } = await import('@/frontend/i18n/messages');
  return translate(resolveLocale(String(locale)) ?? DEFAULT_LOCALE, 'world.discover');
}
