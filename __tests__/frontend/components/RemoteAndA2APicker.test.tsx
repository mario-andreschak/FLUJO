/** @jest-environment jsdom */
/**
 * The "Fleet & A2A" choice of a chat, a second opinion and a meeting: the names of the Fleet page, one entry per
 * model, and for a machine that cannot be asked what is wrong and what to do.
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import RemoteAndA2APicker, { type RemoteAndA2APickerProps } from '@/frontend/components/Chat/RemoteAndA2APicker';
import type { A2APeerView } from '@/shared/types/a2a';
import type { FleetDirectoryEntry } from '@/shared/types/fleet';
import type { Model } from '@/shared/types/model';

const mockTryLoadModels = jest.fn<Promise<Model[] | null>, []>();
jest.mock('@/frontend/services/model', () => ({ modelService: { tryLoadModels: () => mockTryLoadModels() } }));

const FLY = 'm_abcdefghijklmnopqrstuvwxyz';
const LAPTOP = 'm_bbcdefghijklmnopqrstuvwxyz';
const DOCKER = 'm_cbcdefghijklmnopqrstuvwxyz';

const machine = (over: Partial<FleetDirectoryEntry>): FleetDirectoryEntry => ({
  machineId: FLY, name: 'Fly.io 1', kind: 'fly', isThis: false, state: 'online', scopesHeld: ['models'], ...over,
} as FleetDirectoryEntry);

const flyOffers = {
  models: [
    { id: 'big', name: 'Big model', callAs: 'model-Big model' },
    { id: 'small', name: 'Small model', callAs: 'model-Small model' },
  ],
  agents: [{ id: 'coder', name: 'Coder', callAs: 'flow-Coder', isDefault: true }],
  tools: [],
};

const savedModel = {
  id: 'saved-big', name: 'model-Big model', displayName: 'Big model · Fly.io 1', provider: 'fleet', adapter: 'fleet',
  baseUrl: `http://127.0.0.1:4200/api/fleet/machines/${FLY}/v1`, ApiKey: '', supportsTools: true,
  fleet: { machineId: FLY, offered: 'Big model', callAs: 'model-Big model', kind: 'model' },
} as unknown as Model;

const peer = (over: Partial<A2APeerView> = {}): A2APeerView => ({
  id: 'peer-1', name: 'Research peer', url: 'https://peer.example.com', cardUrl: '', endpointUrl: 'https://peer.example.com/a2a',
  hasAuthToken: false, createdAt: 1, updatedAt: 1, lastCheckedAt: 1,
  card: { name: 'Research peer', description: 'Reads papers', skills: [{ id: 'read', name: 'Read a paper' }, { id: 'compare', name: 'Compare papers' }] },
  ...over,
} as unknown as A2APeerView);

const json = (body: unknown, status = 200) => ({
  ok: status < 400, status, headers: new Headers({ 'content-type': 'application/json' }), json: async () => body, text: async () => JSON.stringify(body),
});
const mockFetch = jest.fn();
let directory: () => unknown;
let peers: () => unknown;

beforeEach(() => {
  mockTryLoadModels.mockReset().mockResolvedValue([savedModel]);
  directory = () => json({ machines: [machine({ offers: flyOffers })] });
  peers = () => json({ peers: [peer()] });
  mockFetch.mockReset().mockImplementation(async (input: string, init?: RequestInit) => {
    if (String(input).includes('/api/fleet/directory')) return directory();
    if (init?.method === 'DELETE') return json({ ok: true });
    return peers();
  });
  Object.defineProperty(global, 'fetch', { configurable: true, writable: true, value: mockFetch });
});

function show(props: Partial<RemoteAndA2APickerProps> = {}) {
  const onPickFleet = jest.fn();
  const onPickA2A = jest.fn();
  render(<RemoteAndA2APicker purpose="guests" onPickFleet={onPickFleet} onPickA2A={onPickA2A} {...props} />);
  return { onPickFleet, onPickA2A };
}

it('offers a model that is already used here once, as the saved model', async () => {
  const { onPickFleet } = show();
  const fly = await screen.findByRole('group', { name: 'Fly.io 1' });
  await within(fly).findByText('In your models as Big model · Fly.io 1');
  expect(within(fly).getAllByRole('button', { name: /Big model/ })).toHaveLength(1);
  fireEvent.click(within(fly).getByRole('button', { name: /Big model/ }));
  expect(onPickFleet).toHaveBeenLastCalledWith(expect.objectContaining({ key: 'model:saved-big', input: { modelId: 'saved-big' } }));
});

it('picks an offer by its name on that machine, and says that this adds it to the models', async () => {
  const { onPickFleet } = show();
  const fly = await screen.findByRole('group', { name: 'Fly.io 1' });
  expect(screen.getByText(/adds it to your models/)).toBeInTheDocument();
  fireEvent.click(within(fly).getByRole('button', { name: /Small model/ }));
  expect(onPickFleet).toHaveBeenLastCalledWith(expect.objectContaining({
    name: 'Small model · Fly.io 1', input: { fleet: { machineId: FLY, target: 'model-Small model', targetKind: 'model' } },
  }));
  fireEvent.click(within(fly).getByRole('button', { name: /Coder/ }));
  expect(onPickFleet).toHaveBeenLastCalledWith(expect.objectContaining({
    input: { fleet: { machineId: FLY, target: 'flow-Coder', targetKind: 'agent' } },
  }));
});

it('shows a machine that cannot be asked with what is wrong and what to do', async () => {
  mockTryLoadModels.mockResolvedValue([]);
  directory = () => json({ machines: [
    machine({ state: 'sleeping' }),
    machine({ machineId: LAPTOP, name: 'Laptop', kind: 'desktop', state: 'online', scopesHeld: [] }),
    machine({ machineId: DOCKER, name: 'Docker 1', kind: 'docker', state: 'offline', problem: { code: 'PEER_UNREACHABLE', message: 'Docker 1 cannot be reached right now.', at: '2026-12-01T00:00:00.000Z' } }),
  ] });
  show();
  const fly = await screen.findByRole('group', { name: 'Fly.io 1' });
  expect(within(fly).getByRole('alert')).toHaveTextContent(/asleep/);
  expect(within(fly).getByRole('link', { name: 'Open Fleet' })).toHaveAttribute('href', '/fleet');
  const laptop = screen.getByRole('group', { name: 'Laptop' });
  expect(within(laptop).getByRole('alert')).toHaveTextContent('Laptop');
  expect(within(laptop).getByRole('link', { name: 'Open Fleet' })).toBeInTheDocument();
  expect(within(screen.getByRole('group', { name: 'Docker 1' })).getByRole('alert')).toHaveTextContent(/cannot be reached.*What to do:/);
});

it('still offers the saved models of a sleeping machine, which wake it', async () => {
  directory = () => json({ machines: [machine({ state: 'sleeping' })] });
  const { onPickFleet } = show();
  const fly = await screen.findByRole('group', { name: 'Fly.io 1' });
  fireEvent.click(await within(fly).findByRole('button', { name: /Big model/ }));
  expect(within(fly).getByRole('alert')).toHaveTextContent(/wake it when they are asked/);
  expect(onPickFleet).toHaveBeenCalledWith(expect.objectContaining({ input: { modelId: 'saved-big' } }));
});

it('says that the list of machines could not be read instead of showing none', async () => {
  directory = () => json({ error: 'The fleet file is damaged.' }, 500);
  show();
  expect(await screen.findByRole('alert')).toBeInTheDocument();
  expect(screen.queryByText('No other FLUJO machine is linked yet.')).not.toBeInTheDocument();
});

it('marks what is picked, and lets a guest be one skill of an A2A agent', async () => {
  const { onPickA2A } = show({ pickedKeys: new Set(['a2a:peer-1:read']) });
  const card = await screen.findByRole('group', { name: 'Research peer' });
  expect(within(card).getByRole('button', { name: /Read a paper/ })).toHaveAttribute('aria-pressed', 'true');
  const compare = within(card).getByRole('button', { name: /Compare papers/ });
  expect(compare).toHaveAttribute('aria-pressed', 'false');
  fireEvent.click(compare);
  expect(onPickA2A).toHaveBeenCalledWith(
    expect.objectContaining({ input: { a2a: { peerId: 'peer-1', peerName: 'Research peer', skillId: 'compare' } } }),
    expect.objectContaining({ id: 'peer-1' }),
  );
});

it('says that an A2A agent without a model here can only be a guest', async () => {
  show({ purpose: 'lead' });
  const card = await screen.findByRole('group', { name: 'Research peer' });
  expect(within(card).getByText(/Ask this agent for a second opinion/)).toBeInTheDocument();
  expect(within(card).queryByRole('button', { name: /Chat with/ })).not.toBeInTheDocument();
});

it('asks before it removes an A2A agent', async () => {
  show();
  fireEvent.click(await screen.findByRole('button', { name: 'Remove Research peer' }));
  expect(mockFetch).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ method: 'DELETE' }));
  fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Remove' }));
  await waitFor(() => expect(screen.queryByRole('group', { name: 'Research peer' })).not.toBeInTheDocument());
  expect(mockFetch).toHaveBeenCalledWith(expect.stringContaining('peer-1'), expect.objectContaining({ method: 'DELETE' }));
});

it('shows the server\'s reason when an A2A address does not work', async () => {
  peers = () => json({ peers: [] });
  show();
  await screen.findByText(/No A2A agent is connected yet/);
  peers = () => json({ error: 'No agent card at this address.' }, 502);
  fireEvent.change(screen.getByLabelText('Address of the agent'), { target: { value: 'https://nothing.example.com' } });
  fireEvent.click(screen.getByRole('button', { name: 'Connect A2A' }));
  expect(await screen.findByText(/No agent card at this address/)).toBeInTheDocument();
  expect(screen.getByLabelText('Address of the agent')).toHaveValue('https://nothing.example.com');
});
