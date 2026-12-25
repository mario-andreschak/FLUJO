import { jsonInPieces } from '@/utils/http/jsonInPieces';

it('writes a long chat piece by piece, and other work gets its turn between the pieces', async () => {
  const chat = {
    id: 'chat', title: 'Ünïcode "quotes" 🙂', flowId: null, currentNodeId: undefined,
    messages: Array.from({ length: 5_000 }, (_, index) => ({ id: `message-${index}`, role: 'user', content: `Text ${index} ${'ä'.repeat(40)}` })),
  };
  const answer = jsonInPieces(chat, { 'Cache-Control': 'private, no-store' });
  expect(answer.headers.get('content-type')).toBe('application/json');
  expect(answer.headers.get('cache-control')).toBe('private, no-store');

  let turns = 0;
  let others = setImmediate(function takeTurn() { turns += 1; others = setImmediate(takeTurn); });
  const pieces: Buffer[] = [];
  const reader = answer.body!.getReader();
  for (let next = await reader.read(); !next.done; next = await reader.read()) {
    pieces.push(Buffer.from(next.value));
  }
  clearImmediate(others);

  expect(pieces.length).toBeGreaterThan(5);
  expect(turns).toBeGreaterThanOrEqual(pieces.length - 1);
  expect(Buffer.concat(pieces).toString('utf8')).toBe(JSON.stringify(chat));
});
