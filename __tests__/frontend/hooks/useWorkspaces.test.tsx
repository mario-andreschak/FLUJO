import { act, renderHook } from '@testing-library/react';
import { useWorkspaces } from '@/frontend/hooks/useWorkspaces';

it('shows the list the start has read without asking for it again', () => {
  global.fetch = jest.fn();
  renderHook(() => useWorkspaces());
  expect(global.fetch).not.toHaveBeenCalled();
});

const answerWith = (workspace: object) => ({ ok: true, json: async () => ({ workspaces: [workspace] }) }) as Response;

it('shows both changes when a name and the folders are saved at once and the first answer comes last', async () => {
  let stored = { name: 'default-workspace', color: '#6656E8', isDefault: true, title: 'Home', roots: ['/old'] };
  const answers: Array<() => void> = [];
  global.fetch = jest.fn((_address, init) => {
    if (init?.method === 'PATCH') stored = { ...stored, ...JSON.parse(String(init.body)) };
    const answer = answerWith(stored);
    if (init?.method !== 'PATCH') return Promise.resolve(answer);
    return new Promise(resolve => { answers.push(() => resolve(answer)); });
  });
  const { result } = renderHook(() => useWorkspaces());
  await act(async () => undefined);
  const { name } = stored;
  await act(async () => {
    void result.current.edit(name, { title: 'Garden' });
    void result.current.edit(name, { roots: ['/new'] });
  });
  const [nameIsSaved, foldersAreSaved] = answers;
  await act(async () => foldersAreSaved());
  await act(async () => nameIsSaved());
  expect(result.current.workspaces).toEqual([stored]);
});
