/** @jest-environment jsdom */
/** The outside agents on the Fleet page: connect one by its address, agree when it answers somewhere else, check it, remove it. */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import OutsideAgents from '@/frontend/components/Fleet/OutsideAgents';
import type { A2APeerView } from '@/shared/types/a2a';

const agent = (over: Partial<A2APeerView> = {}): A2APeerView => ({
  id: 'peer-1', name: 'Research', url: 'https://agents.example.com', cardUrl: '', endpointUrl: 'https://agents.example.com/a2a', hasAuthToken: false,
  createdAt: 1, updatedAt: 1, lastCheckedAt: 1, card: { name: 'Research', description: 'Reads papers', skills: [] }, ...over,
} as unknown as A2APeerView);

const mockFetch = jest.fn();
let agents: A2APeerView[];
let answers: Record<string, Array<[number, unknown]>>;
const sent = (method: string) => mockFetch.mock.calls.filter(([, init]) => init?.method === method).map(([url, init]) => ({ url: String(url), body: init.body ? JSON.parse(init.body) : undefined }));

beforeEach(() => {
  agents = [];
  answers = {};
  mockFetch.mockReset().mockImplementation(async (_url: string, init?: RequestInit) => {
    const [status, body] = init?.method ? answers[init.method].shift()! : [200, { peers: agents }];
    return { ok: status < 400, status, json: async () => body };
  });
  Object.defineProperty(global, 'fetch', { configurable: true, writable: true, value: mockFetch });
});

function show() {
  const onNotice = jest.fn();
  render(<OutsideAgents onNotice={onNotice} />);
  return onNotice;
}
const type = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

it('connects an agent by its address, with a name and an access key when the person gives them', async () => {
  answers.POST = [[201, { peer: agent({ name: 'Paper reader' }) }]];
  const onNotice = show();
  expect(await screen.findByText('Agents of other programs can answer in your chats too.')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Connect an outside agent' }));
  type(/^Address/, 'https://agents.example.com');
  type(/^Name/, 'Paper reader');
  type(/^Access key/, 'secret');
  fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(sent('POST')[0].body).toEqual({ url: 'https://agents.example.com', name: 'Paper reader', authToken: 'secret' });
  expect(within(screen.getByRole('list')).getByText('Paper reader')).toBeInTheDocument();
  expect(onNotice).toHaveBeenCalledWith('Paper reader is connected. You can ask it in every chat.');
});

it('warns before an access key travels unencrypted', async () => {
  show();
  fireEvent.click(await screen.findByRole('button', { name: 'Connect an outside agent' }));
  type(/^Address/, 'http://192.168.0.7:4200');
  expect(screen.queryByText(/others on the way could read the key/)).not.toBeInTheDocument();
  type(/^Access key/, 'secret');
  expect(screen.getByText(/others on the way could read the key/)).toBeInTheDocument();
  type(/^Address/, 'https://192.168.0.7:4200');
  expect(screen.queryByText(/others on the way could read the key/)).not.toBeInTheDocument();
});

it('uses another address only after the person agreed to it', async () => {
  answers.POST = [
    [400, { error: 'This agent answers at another address.', code: 'a2a_other_address', address: 'https://elsewhere.example.net/a2a' }],
    [201, { peer: agent() }],
  ];
  show();
  fireEvent.click(await screen.findByRole('button', { name: 'Connect an outside agent' }));
  type(/^Address/, 'https://agents.example.com');
  fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('https://elsewhere.example.net/a2a');
  expect(sent('POST')).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'Use this address' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(sent('POST')[1].body).toEqual({ url: 'https://agents.example.com', confirmedOrigin: 'https://elsewhere.example.net/a2a' });
});

it('keeps what was typed and says why when the address does not work', async () => {
  answers.POST = [[400, { error: 'No agent answers at this address.' }]];
  show();
  fireEvent.click(await screen.findByRole('button', { name: 'Connect an outside agent' }));
  type(/^Address/, 'nothing.example.com');
  fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
  expect(await screen.findByText('No agent answers at this address.')).toBeInTheDocument();
  expect(screen.getByLabelText(/^Address/)).toHaveValue('nothing.example.com');
});

it('checks an agent and says whether it answers', async () => {
  agents = [agent()];
  answers.PATCH = [[400, { error: 'The agent cannot be reached.' }], [200, { peer: agent({ card: { name: 'Research', description: 'Reads books', skills: [] } as never }) }]];
  const onNotice = show();
  const check = await screen.findByRole('button', { name: 'Check Research now' });
  fireEvent.click(check);
  expect(await screen.findByText('The agent cannot be reached.')).toBeInTheDocument();
  await waitFor(() => expect(check).toBeEnabled());
  fireEvent.click(check);
  expect(await screen.findByText('Reads books')).toBeInTheDocument();
  expect(screen.queryByText('The agent cannot be reached.')).not.toBeInTheDocument();
  expect(onNotice).toHaveBeenCalledWith('Research answers.');
});

it('asks once before it removes an agent, and names the AIs that stay', async () => {
  agents = [agent()];
  answers.DELETE = [[200, { deleted: true, modelsLeft: ['Research · Read'] }]];
  const onNotice = show();
  fireEvent.click(await screen.findByRole('button', { name: 'Remove Research' }));
  expect(sent('DELETE')).toHaveLength(0);
  fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Remove' }));
  await waitFor(() => expect(screen.queryByText('Reads papers')).not.toBeInTheDocument());
  expect(sent('DELETE')[0].url).toContain('/api/a2a/peers/peer-1');
  expect(onNotice).toHaveBeenCalledWith(expect.stringContaining('Research · Read'));
});
