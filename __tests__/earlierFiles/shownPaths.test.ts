import path from 'node:path';
import { shownPaths } from '@/backend/services/earlierFiles/shownPaths';
import { canonicalRealpath } from '@/utils/realpath';
import { getWorkspaceDataDir } from '@/utils/workspace';

const mockFolders = new Map<string, string>();
jest.mock('@/backend/services/approvals/chatPlace', () => ({ realFolderOf: async (chat: string) => mockFolders.get(chat) }));

it('says a file of a chat without a folder from the folder of FLUJO on, and one from elsewhere whole', async () => {
  const shown = await shownPaths('chat');
  expect(shown(path.join(await canonicalRealpath(getWorkspaceDataDir()), 'notes', 'a.txt'))).toBe('notes/a.txt');
  const elsewhere = path.resolve('/elsewhere/a.txt');
  expect(shown(elsewhere)).toBe(elsewhere);
});

it('says a file from the folder of the chat on', async () => {
  const folder = path.resolve('/work/shop');
  mockFolders.set('shop', folder);
  expect((await shownPaths('shop'))(path.join(folder, 'src', 'a.ts'))).toBe('src/a.ts');
});
