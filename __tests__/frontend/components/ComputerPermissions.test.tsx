import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import ComputerPermissions from '@/frontend/components/mcp/page/ComputerPermissions';
import PermissionQuestion from '@/frontend/components/Chat/PermissionQuestion';

const view = {
  browser: { everyone: false, agents: [{ id: 'a', name: 'Research' }] },
  screen: { everyone: false, agents: [], unavailable: 'no-screen' },
};
const originalFetch = global.fetch;
afterEach(() => { global.fetch = originalFetch; });

it('takes a permission back and shows why the other one is not possible here', async () => {
  const saved: unknown[] = [];
  global.fetch = jest.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method !== 'PUT') return { ok: true, json: async () => view };
    saved.push(JSON.parse(String(init.body)));
    return { ok: true, json: async () => ({ ...view, browser: { everyone: false, agents: [] } }) };
  }) as never;
  render(<ComputerPermissions />);
  expect(await screen.findByText(/no screen FLUJO can see/)).toBeInTheDocument();
  expect(screen.queryByRole('combobox', { name: 'See the screen' })).not.toBeInTheDocument();
  fireEvent.keyDown(screen.getByText('Research').closest('.MuiChip-root')!, { key: 'Delete' });
  fireEvent.keyUp(screen.getByText('Research').closest('.MuiChip-root')!, { key: 'Delete' });
  await waitFor(() => expect(screen.queryByText('Research')).not.toBeInTheDocument());
  expect(saved).toEqual([{ capability: 'browser', everyone: false, agents: [] }]);
});

it.each([
  [403, 'Only the person at the computer of FLUJO can see and change this.', false],
  [500, 'This could not be loaded.', true],
])('says why nothing can be chosen when FLUJO answers %s', async (status, text, canTryAgain) => {
  global.fetch = jest.fn(async () => ({ ok: false, status, json: async () => ({ error: 'No' }) })) as never;
  render(<ComputerPermissions />);
  expect(await screen.findByText(text)).toBeInTheDocument();
  expect(screen.queryAllByRole('button', { name: 'Try again' })).toHaveLength(canTryAgain ? 1 : 0);
});

it('answers the question in the chat with one click', () => {
  const onAnswer = jest.fn();
  render(<PermissionQuestion permission="screen" onAnswer={onAnswer} />);
  expect(screen.getByText(/picture of everything on it/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Allow for this agent' }));
  expect(onAnswer).toHaveBeenCalledWith('Allow for this agent');
});
