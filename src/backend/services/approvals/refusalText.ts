const REFUSED = 'tool denied';
const WITH_WORDS = `${REFUSED}\nThe person said: `;

/** What an AI reads when a person did not allow its call, with the words the person wrote to it. */
export const refusalText = (said?: string): string => (said ? `${WITH_WORDS}${said}` : REFUSED);

/** The words in a `refusalText`. Undefined for any other text. */
export function refusalIn(text: string): { said?: string } | undefined {
  if (text === REFUSED) return {};
  return text.startsWith(WITH_WORDS) ? { said: text.slice(WITH_WORDS.length) } : undefined;
}
