/** A chat in a backup is JSON with one message per line, so that no reader ever needs all of it as one text. */
const OPENING = ',"messages":[';
const CLOSING = ']}';

export function* chatFileLines(chat: Record<string, unknown>, messages: Iterable<unknown>): Generator<Buffer> {
  const head = JSON.stringify(chat);
  yield Buffer.from(`${head.slice(0, -1)}${OPENING}\n`);
  let before = '';
  for (const message of messages) {
    yield Buffer.from(`${before}${JSON.stringify(message)}`);
    before = ',\n';
  }
  yield Buffer.from(`\n${CLOSING}`);
}

export async function* linesOf(chunks: AsyncIterable<Buffer>): AsyncGenerator<Buffer> {
  let begun: Buffer[] = [];
  for await (const chunk of chunks) {
    let from = 0;
    for (let end = chunk.indexOf(10); end >= 0; end = chunk.indexOf(10, from)) {
      yield Buffer.concat([...begun, chunk.subarray(from, end)]);
      begun = [];
      from = end + 1;
    }
    if (from < chunk.length) begun.push(chunk.subarray(from));
  }
  if (begun.length) yield Buffer.concat(begun);
}

/** Reads such a file, and any other JSON as a whole. `change` may correct each line before it is read. */
export async function readChatFile(chunks: AsyncIterable<Buffer>, change = (line: string) => line): Promise<unknown> {
  const lines = linesOf(chunks);
  const first = String((await lines.next()).value ?? '');
  if (!first.endsWith(OPENING)) {
    const rest = [first];
    for await (const line of lines) rest.push(line.toString());
    return JSON.parse(change(rest.join('\n')));
  }
  const chat = JSON.parse(change(`${first.slice(0, -OPENING.length)}}`)) as Record<string, unknown>;
  const messages: unknown[] = [];
  for await (const bytes of lines) {
    const line = bytes.toString();
    if (line === CLOSING) return { ...chat, messages };
    if (line) messages.push(JSON.parse(change(line.replace(/,$/, ''))));
  }
  throw new SyntaxError('The end of the chat is missing.');
}
