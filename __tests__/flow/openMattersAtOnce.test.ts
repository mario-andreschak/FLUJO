/** Everything that waits for a person is read with the first look, however many chats ask. */
import { shownAppNames } from '@/backend/services/fleet/shownServerName';
import { listOpenMatters } from '@/backend/services/pendingInputs/matterNews';
import { chatsThatAsk, openMattersOf } from '@/backend/services/pendingInputs/openMatters';
import { runWithWorkspace } from '@/utils/workspace';

jest.mock('@/backend/services/pendingInputs/openMatters', () => ({
  chatOfMatter: (id: string) => id.split('~')[0], chatsThatAsk: jest.fn(), openMattersOf: jest.fn(),
}));
jest.mock('@/backend/services/fleet/shownServerName', () => ({ shownAppNames: jest.fn(async () => new Map()) }));
jest.mock('@/backend/services/fleet/machineMatters', () => ({ followMachineMatters: () => () => undefined, machinesThatAsk: async () => [], mattersOfMachine: async () => [] }));

const chats = Array.from({ length: 40 }, (_, at) => `chat-${at}`);
const look = () => runWithWorkspace('open-matters-at-once', () => listOpenMatters({ personas: true, machines: false }));

it('opens each chat that asks once, several at a time, reads the names of the apps once, and a chat that could not be read with the next look', async () => {
  let [atOnce, most] = [0, 0];
  let isBroken = true;
  jest.mocked(chatsThatAsk).mockResolvedValue(new Set(chats));
  jest.mocked(openMattersOf).mockImplementation(async (chat, namesOfApps) => {
    await namesOfApps();
    most = Math.max(most, atOnce += 1);
    await new Promise((resolve) => setImmediate(resolve));
    atOnce -= 1;
    if (chat === 'chat-39' && isBroken) throw new Error('busy');
    return { matters: [{ id: `${chat}~question`, chat } as never], onlyHere: false };
  });
  await expect(look()).rejects.toThrow('busy');
  isBroken = false;
  expect((await look()).matters.map(({ chat }) => chat).sort()).toEqual([...chats].sort());
  expect(most).toBeGreaterThan(1);
  const looks = jest.mocked(openMattersOf).mock.calls.map(([chat]) => chat);
  expect(looks.filter((chat) => chat === 'chat-0').length).toBeLessThanOrEqual(2);

  jest.mocked(openMattersOf).mockClear();
  jest.mocked(shownAppNames).mockClear();
  await look();
  expect(jest.mocked(openMattersOf).mock.calls.map(([chat]) => chat).sort()).toEqual([...chats].sort());
  expect(shownAppNames).toHaveBeenCalledTimes(1);
});
