/** How the AI is told that the whole result of a tool is kept, and where. */
export const wordsOfStoredResult = (bytes: number, lines: number, address: string): string =>
  `the full ${bytes}-byte (${lines}-line) result is stored as run resource ${address};`;

/** The result that was too large for the AI, as its shortened text names it. */
export function storedResultIn(text: string): { bytes: number; address: string } | undefined {
  const [, bytes, address] = /the full (\d+)-byte \(\d+-line\) result is stored as run resource ([^\s;]+);/.exec(text) ?? [];
  return address ? { bytes: Number(bytes), address } : undefined;
}
