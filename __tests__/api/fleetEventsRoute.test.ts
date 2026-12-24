const mockStartFleetEvents = jest.fn();
const mockRecentFleetEvents = jest.fn();
const mockSubscribeFleetEvents = jest.fn();

jest.mock('@/app/api/_workspace', () => ({ withWorkspaceRoute: (handler: unknown) => handler }));
jest.mock('@/app/api/fleet/_access', () => ({ fleetReadDenied: jest.fn(async () => null) }));
jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: jest.fn(async () => null) }));
jest.mock('@/backend/services/fleet/events', () => ({
  startFleetEvents: (...args: unknown[]) => mockStartFleetEvents(...args),
  recentFleetEvents: (...args: unknown[]) => mockRecentFleetEvents(...args),
  subscribeFleetEvents: (...args: unknown[]) => mockSubscribeFleetEvents(...args),
}));

import { GET } from '@/app/api/fleet/events/route';
import type { FleetEvent } from '@/shared/types/fleet';

const event = (id: string, text: string): FleetEvent => ({
  id, at: '2026-12-23T12:00:00.000Z', kind: 'machine.linked', machineId: 'machine-a', text,
});

async function streamText(response: Response, events: number): Promise<string> {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let text = '';
  try {
    while ((text.match(/event: fleet/g) ?? []).length < events) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const next = await Promise.race([
        reader.read(),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('The kept Fleet events were not replayed.')), 1_000); }),
      ]).finally(() => clearTimeout(timer));
      if (next.done) break;
      text += decoder.decode(next.value, { stream: true });
    }
    return text;
  } finally {
    await reader.cancel();
  }
}

beforeEach(() => {
  jest.clearAllMocks();
  mockStartFleetEvents.mockResolvedValue(undefined);
  mockSubscribeFleetEvents.mockReturnValue(jest.fn());
});

it('waits for saved activity and replays the kept window when a temporary step cursor was not persisted', async () => {
  const kept = [event('kept-1', 'Machine A was linked.'), event('kept-2', 'Machine A answers again.')];
  mockRecentFleetEvents.mockReturnValue(kept);
  let finish!: () => void;
  mockStartFleetEvents.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));

  let settled = false;
  const pending = (GET as unknown as (request: Request) => Promise<Response>)(
    new Request('http://localhost/api/fleet/events?after=temporary-step-id'),
  ).then(response => { settled = true; return response; });
  await Promise.resolve();
  expect(settled).toBe(false);
  expect(mockSubscribeFleetEvents).not.toHaveBeenCalled();

  finish();
  const text = await streamText(await pending, kept.length);
  expect(mockStartFleetEvents).toHaveBeenCalledTimes(1);
  expect(mockSubscribeFleetEvents).toHaveBeenCalledTimes(1);
  for (const keptEvent of kept) expect(text).toContain(`"id":"${keptEvent.id}"`);
});
