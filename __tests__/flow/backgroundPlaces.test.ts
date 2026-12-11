/**
 * The waiting line for helpers and background children (#1706): wait instead
 * of refuse, fair between chats, provider shares, and nothing stays taken.
 */
import { setAgentCapacitySettings } from '@/backend/execution/flow/agentCapacityNow';
import {
  acquireBackgroundPlace,
  backgroundPlaceDiagnostics,
  BackgroundPlaceStopped,
  providerPlaceKey,
  providerPlaceLimit,
  recheckBackgroundPlaces,
} from '@/backend/execution/flow/backgroundPlaces';

const settle = () => new Promise(resolve => setImmediate(resolve));

afterEach(() => {
  setAgentCapacitySettings({});
  expect(backgroundPlaceDiagnostics()).toMatchObject({ running: 0, waiting: 0 });
});

it('waits for a free place instead of refusing, and says so once', async () => {
  setAgentCapacitySettings({ maxHelpers: 1 });
  const first = await acquireBackgroundPlace({ owner: 'chat-a' });
  const onWaiting = jest.fn();
  let granted = false;
  const second = acquireBackgroundPlace({ owner: 'chat-a', onWaiting }).then(place => { granted = true; return place; });
  await settle();
  expect(onWaiting).toHaveBeenCalledTimes(1);
  expect(granted).toBe(false);
  expect(backgroundPlaceDiagnostics()).toMatchObject({ running: 1, waiting: 1 });
  first.release();
  first.release();
  const place = await second;
  expect(place.waitedMs).toBeGreaterThanOrEqual(0);
  place.release();
});

it('lets the chat with the fewest places go first, then the longest wait', async () => {
  setAgentCapacitySettings({ maxHelpers: 2 });
  const big1 = await acquireBackgroundPlace({ owner: 'workflow-chat' });
  const big2 = await acquireBackgroundPlace({ owner: 'workflow-chat' });
  const order: string[] = [];
  const bigWaiter = acquireBackgroundPlace({ owner: 'workflow-chat' }).then(place => { order.push('workflow'); return place; });
  const smallWaiter = acquireBackgroundPlace({ owner: 'other-chat' }).then(place => { order.push('other'); return place; });
  await settle();
  big1.release();
  const small = await smallWaiter;
  expect(order).toEqual(['other']);
  big2.release();
  const big3 = await bigWaiter;
  expect(order).toEqual(['other', 'workflow']);
  small.release();
  big3.release();
});

it('a stopped waiter leaves the line and frees the way for the next one', async () => {
  setAgentCapacitySettings({ maxHelpers: 1 });
  const holder = await acquireBackgroundPlace({ owner: 'a' });
  const controller = new AbortController();
  const stopped = acquireBackgroundPlace({ owner: 'a', signal: controller.signal });
  const next = acquireBackgroundPlace({ owner: 'b' });
  controller.abort();
  await expect(stopped).rejects.toBeInstanceOf(BackgroundPlaceStopped);
  holder.release();
  (await next).release();
});

it('more places in Settings let waiters in without a release', async () => {
  setAgentCapacitySettings({ maxHelpers: 1 });
  const holder = await acquireBackgroundPlace({ owner: 'a' });
  const waiting = acquireBackgroundPlace({ owner: 'a' });
  setAgentCapacitySettings({ maxHelpers: 2 });
  recheckBackgroundPlaces();
  const place = await waiting;
  place.release();
  holder.release();
});

it('gives agent CLIs and models on this computer their own smaller share', async () => {
  setAgentCapacitySettings({ maxHelpers: 8 });
  expect(providerPlaceKey({ provider: 'claude-subscription', adapter: 'claude-cli' })).toBe('cli:claude-cli');
  expect(providerPlaceKey({ provider: 'ollama', baseUrl: 'http://localhost:11434/v1' })).toBe('local:localhost:11434');
  expect(providerPlaceKey({ provider: 'openai', baseUrl: 'http://127.0.0.1:8000/v1' })).toBe('local:127.0.0.1:8000');
  expect(providerPlaceKey({ provider: 'anthropic' })).toBe('api:anthropic');
  expect(providerPlaceLimit('local:localhost:11434')).toBe(2);
  expect(providerPlaceLimit('api:anthropic')).toBe(8);
  const cli = providerPlaceLimit('cli:claude-cli');
  expect(cli).toBeGreaterThanOrEqual(1);
  expect(cli).toBeLessThanOrEqual(4);

  const local1 = await acquireBackgroundPlace({ owner: 'a', provider: 'local:ollama' });
  const local2 = await acquireBackgroundPlace({ owner: 'a', provider: 'local:ollama' });
  let localGranted = false;
  const local3 = acquireBackgroundPlace({ owner: 'a', provider: 'local:ollama' }).then(place => { localGranted = true; return place; });
  // Another provider still gets a place while the local model is busy.
  const api = await acquireBackgroundPlace({ owner: 'a', provider: 'api:anthropic' });
  await settle();
  expect(localGranted).toBe(false);
  local1.release();
  const third = await local3;
  for (const place of [local2, third, api]) place.release();
});
