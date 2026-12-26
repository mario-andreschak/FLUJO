/** A chat waits for a computer whose line broke just now, and only for that. */
jest.mock('node:timers/promises', () => ({ setTimeout: async (ms: number) => { jest.advanceTimersByTime(ms); } }));
jest.mock('@/backend/services/mcp', () => ({ mcpService: { getServerStatus: jest.fn() } }));
jest.mock('@/backend/services/mcp/untilAppIsReady', () => ({ tellWait: jest.fn() }));
jest.mock('@/backend/services/fleet/links', () => ({ getLink: async (machineId: string) => ({ machineId }) }));
jest.mock('@/backend/services/fleet/client', () => ({ machineAnswers: jest.fn() }));

import { isBackSoon } from '@/backend/execution/flow/handlers/isBackSoon';
import { machineAnswers } from '@/backend/services/fleet/client';
import { mcpService } from '@/backend/services/mcp';
import { tellWait } from '@/backend/services/mcp/untilAppIsReady';
import { APP_AWAY_WAIT_STATUS } from '@/shared/types/mcp/appWait';

const status = mcpService.getServerStatus as jest.Mock;
const answers = machineAnswers as jest.Mock;
const over = jest.fn();

const away = (secondsAgo: number, code = 'PEER_UNREACHABLE') => status.mockResolvedValue({
  status: 'error', away: { machineId: 'm', machine: 'Laptop', code, said: '', since: new Date(Date.now() - secondsAgo * 1_000).toISOString() },
});

beforeEach(() => { jest.useFakeTimers(); jest.clearAllMocks(); answers.mockReset().mockResolvedValue(false); jest.mocked(tellWait).mockReturnValue(over); });
afterEach(() => jest.useRealTimers());

it('goes on as soon as the computer answers again, and says in the chat what it waits for', async () => {
  away(2);
  answers.mockResolvedValueOnce(false).mockResolvedValueOnce(false).mockResolvedValue(true);
  await expect(isBackSoon('app', { conversationId: 'chat' })).resolves.toBe(true);
  expect(tellWait).toHaveBeenCalledWith('chat', 'Laptop', APP_AWAY_WAIT_STATUS);
  expect(over).toHaveBeenCalledTimes(1);
});

it('gives up after a while', async () => {
  away(2);
  await expect(isBackSoon('app', { conversationId: 'chat' })).resolves.toBe(false);
  expect(over).toHaveBeenCalledTimes(1);
});

it('ends its wait when the person stops the work', async () => {
  away(2);
  const stop = new AbortController();
  answers.mockImplementation(async () => { stop.abort(); return false; });
  await expect(isBackSoon('app', { signal: stop.signal })).resolves.toBe(false);
  expect(answers).toHaveBeenCalledTimes(1);
});

it.each([
  ['a computer that is away for longer', () => away(60)],
  ['a computer that is locked', () => away(1, 'LOCKED')],
  ['an app that does not work for another reason', () => status.mockResolvedValue({ status: 'error' })],
])('does not wait for %s', async (_, happens) => {
  happens();
  await expect(isBackSoon('app', { conversationId: 'chat' })).resolves.toBe(false);
  expect(tellWait).not.toHaveBeenCalled();
});
