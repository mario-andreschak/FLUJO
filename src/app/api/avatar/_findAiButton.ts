/** What the button that looks for an AI is called, in the language somebody speaks. */
export async function findAiButton(locale: unknown): Promise<string> {
  const { DEFAULT_LOCALE, resolveLocale, translate } = await import('@/frontend/i18n');
  return translate(resolveLocale(String(locale)) ?? DEFAULT_LOCALE, 'world.discover');
}
