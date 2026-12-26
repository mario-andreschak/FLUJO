import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { PeopleListGone } from '@/frontend/access/PeopleListGone';

const LIST = '/data/accounts/accounts.json';
const onBack = jest.fn();
const answers = jest.fn<{ status: number; body: unknown }, [string, unknown]>();
beforeEach(() => {
  jest.clearAllMocks();
  globalThis.fetch = jest.fn(async (address: string, init?: RequestInit) => {
    const { status, body } = answers(address, init?.body && JSON.parse(String(init.body)));
    return { ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) };
  }) as unknown as typeof fetch;
});

it('says at this computer where the old list belongs, and makes a new first person', async () => {
  answers.mockReturnValue({ status: 200, body: { mode: 'on' } });
  render(<PeopleListGone gone={{ problem: 'missing', installMode: 'npm', listBelongsAt: LIST }} onBack={onBack} />);
  expect(screen.getByText(LIST)).toBeInTheDocument();
  expect(screen.queryByText(/npx flujo-ai/)).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Use this list' })).not.toBeInTheDocument();

  fireEvent.change(screen.getByLabelText('Your sign-in name'), { target: { value: 'mia' } });
  for (const field of screen.getAllByLabelText(/passphrase|password/i).filter(element => element instanceof HTMLInputElement)) {
    fireEvent.change(field, { target: { value: 'a passphrase nobody guesses' } });
  }
  fireEvent.click(screen.getByRole('button', { name: 'Make this person' }));
  await waitFor(() => expect(onBack).toHaveBeenCalledWith(true));
  expect(answers).toHaveBeenCalledWith('/api/accounts/mode', expect.objectContaining({ enabled: true, name: 'mia' }));
});

it('goes on with the list that lies here only when the person says so', async () => {
  answers.mockReturnValue({ status: 200, body: { mode: 'on' } });
  render(<PeopleListGone gone={{ problem: 'other', installMode: 'git', listBelongsAt: LIST }} onBack={onBack} />);
  fireEvent.click(screen.getByRole('button', { name: 'Use this list' }));
  await waitFor(() => expect(onBack).toHaveBeenCalledWith(false));
  expect(answers).toHaveBeenCalledWith('/api/accounts/mode', { enabled: true });
});

it.each([
  ['container', 'docker compose exec flujo node scripts/accounts-cli.mjs'],
  ['git', 'npm run users --'],
  ['npm', 'npx flujo-ai users'],
  ['desktop', 'npx flujo-ai users'],
] as const)('gives somebody elsewhere only the lines for the terminal of that computer (%s)', (installMode, command) => {
  render(<PeopleListGone gone={{ problem: 'other', installMode }} onBack={onBack} />);
  for (const line of ['list', 'on', 'init anna']) expect(screen.getByText(`${command} ${line}`)).toBeInTheDocument();
  expect(screen.getByText('Write the sign-in name you want in place of anna:')).toBeInTheDocument();
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
});
