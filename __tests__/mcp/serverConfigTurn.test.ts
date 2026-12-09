import { SERVER_CONFIG_TURN_WAIT_MS, withServerConfigTurn } from '@/backend/services/mcp/serverConfigTurn';
import { nextTurn } from '../helpers/waitFor';

afterEach(() => {
  jest.useRealTimers();
});

describe('app list turns (#1577)', () => {
  it('runs changes one after another, in the order they asked', async () => {
    const order: string[] = [];
    const step = (name: string) => withServerConfigTurn(async () => {
      order.push(`${name} start`);
      await nextTurn();
      order.push(`${name} end`);
    });
    await Promise.all([step('a'), step('b'), step('c')]);
    expect(order).toEqual(['a start', 'a end', 'b start', 'b end', 'c start', 'c end']);
  });

  it('lets a change that is already in its turn take the turn again without waiting', async () => {
    const result = await withServerConfigTurn(() => withServerConfigTurn(async () => 'inner'));
    expect(result).toBe('inner');
  });

  it('a failed change hands the turn on', async () => {
    await expect(withServerConfigTurn(async () => { throw new Error('disk full'); })).rejects.toThrow('disk full');
    await expect(withServerConfigTurn(async () => 'next')).resolves.toBe('next');
  });

  it('a change that never finishes holds the next one back only for a bounded time', async () => {
    jest.useFakeTimers();
    void withServerConfigTurn(() => new Promise<never>(() => undefined));
    let ran = false;
    const next = withServerConfigTurn(async () => { ran = true; });
    await jest.advanceTimersByTimeAsync(SERVER_CONFIG_TURN_WAIT_MS - 1);
    expect(ran).toBe(false);
    await jest.advanceTimersByTimeAsync(1);
    await next;
    expect(ran).toBe(true);
  });
});
