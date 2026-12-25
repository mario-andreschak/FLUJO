/** What an AI reads when a person did not allow its call, with the words the person wrote to it. */
export const refusalText = (said?: string): string => (said ? `tool denied\nThe person said: ${said}` : 'tool denied');
