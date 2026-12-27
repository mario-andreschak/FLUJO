import { act, renderHook, waitFor } from '@testing-library/react';
import { useMarket } from '@/frontend/components/mcp/page/add/useMarket';
import { reasonParts } from '@/frontend/utils/request';

const page = (names: string[], nextCursor?: string) => ({ servers: names.map(name => ({ server: { name } })), metadata: { nextCursor } });
const answers = (...given: [status: number, body: object][]) => {
  const fetched = jest.fn(async (_address: string) => {
    const [status, body] = given.shift()!;
    return { ok: status < 400, status, json: async () => body };
  });
  global.fetch = fetched as unknown as typeof fetch;
  return fetched;
};
const search = (words: string) => renderHook(props => useMarket(props.words), { initialProps: { words } });
const namesOf = ({ current }: { current: ReturnType<typeof useMarket> }) => current.results.map(({ server }) => server.name);

it('asks for the next page and shows no app twice, also when the place in the list was forgotten', async () => {
  const fetched = answers([200, page(['mail', 'notes'], 'second')], [410, {}], [200, page(['mail', 'maps'])]);
  const { result } = search('m');
  await waitFor(() => expect(namesOf(result)).toEqual(['mail', 'notes']));
  act(() => result.current.more!());
  await waitFor(() => expect(namesOf(result)).toEqual(['mail', 'notes', 'maps']));
  expect(fetched.mock.calls.map(([address]) => new URLSearchParams(address.split('?')[1]).get('cursor'))).toEqual([null, 'second', null]);
  expect(result.current.more).toBeUndefined();
});

it('keeps what it found when the next page does not come, and forgets the failure once it does', async () => {
  answers([200, page(['mail'], 'second')], [502, { error: 'Not now' }], [200, page(['maps'])]);
  const { result } = search('m');
  await waitFor(() => expect(namesOf(result)).toEqual(['mail']));
  act(() => result.current.more!());
  await waitFor(() => expect(reasonParts(result.current.failed ?? '').details).toBe('Not now'));
  expect(namesOf(result)).toEqual(['mail']);
  expect(result.current.more).toBeUndefined();
  act(() => result.current.tryAgain());
  await waitFor(() => expect(namesOf(result)).toEqual(['mail', 'maps']));
  expect(result.current.failed).toBeUndefined();
});

it('says why the market did not answer and asks again', async () => {
  answers([500, { error: 'Not now' }], [200, page(['mail'])]);
  const { result } = search('m');
  await waitFor(() => expect(reasonParts(result.current.failed ?? '').details).toBe('Not now'));
  act(() => result.current.tryAgain());
  await waitFor(() => expect(namesOf(result)).toEqual(['mail']));
});
