const REFUSED = 'tool denied';
// An AI follows new instructions in the result of a tool only when it can see that they come from its user.
const WITH_WORDS = 'The user doesn\'t want to proceed with this tool use. The tool use was rejected and did not run. To tell you how to proceed, the user said:\n';
const WITH_WORDS_BEFORE = `${REFUSED}\nThe person said: `;

/** What an AI reads when a person did not allow its call, with the words the person wrote to it. */
export const refusalText = (said?: string): string => (said ? `${WITH_WORDS}${said}` : REFUSED);

/** The words in a `refusalText`, also in one of an older FLUJO. Undefined for any other text. */
export function refusalIn(text: string): { said?: string } | undefined {
  if (text === REFUSED) return {};
  const beginning = [WITH_WORDS, WITH_WORDS_BEFORE].find((words) => text.startsWith(words));
  return beginning === undefined ? undefined : { said: text.slice(beginning.length) };
}
