/** @jest-environment ./jest.environment.jsdom.cjs */
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { AnswererChooser } from '@/frontend/chat/setup/AnswererChooser';
import { AppsChooser, appsWords } from '@/frontend/chat/setup/AppsChooser';
import { FolderChooser } from '@/frontend/chat/setup/FolderChooser';
import type { SetupServices } from '@/frontend/chat/setup/services';
import type { LinkedMachine } from '@/shared/types/fleet';
import type { Model } from '@/shared/types/model';
import { installChangeStream } from '../../../helpers/changeStream';
import { letTheBrowserMeasure } from '../../../helpers/browserParts';
import { showPart } from './setupPage';

const laptop = `m_${'l'.repeat(26)}`;
const studio = `m_${'s'.repeat(26)}`;
const brainOf = (machineId: string, name: string): Model => ({
  id: `fleet:${machineId}:0123456789ab`, name: 'brain', displayName: `Brain · ${name}`, ApiKey: '', provider: 'fleet', adapter: 'fleet',
  fleet: { machineId, offered: 'brain', callAs: 'brain', kind: 'model', shownAs: `brain · ${name}` },
});
const brains = [brainOf(laptop, 'Laptop'), brainOf(studio, 'Studio PC')];
const folder = { path: '/projects/website', name: 'website' };

let linked: LinkedMachine[];
const asked = jest.fn();

beforeAll(letTheBrowserMeasure);
beforeEach(() => {
  window.localStorage.clear();
  installChangeStream();
  asked.mockClear();
  linked = [{ machineId: laptop, name: 'Laptop', awaySince: new Date(2026, 0, 2, 7, 46).toISOString() }, { machineId: studio, name: 'Studio PC' }];
  global.fetch = jest.fn(async (url: string) => {
    asked(url);
    if (url !== '/api/fleet/linked') throw new TypeError('Failed to fetch');
    return { ok: true, status: 200, headers: new Map([['content-type', 'application/json']]), json: async () => ({ machines: linked }), text: async () => JSON.stringify({ machines: linked }) };
  }) as unknown as typeof fetch;
});

const chooser = <AppsChooser apps={[]} help="" onChange={() => undefined} onTools={() => undefined} />;
const show = (part: React.ReactNode, services: Partial<SetupServices> = {}) => showPart(part, { services });
const app = (server: string, machineId?: string) => ({ server, name: server, needsAttention: true, machineId });

test('an AI of a machine that is away says since when, and can still be chosen', async () => {
  const onChange = jest.fn();
  const { container } = await show(<AnswererChooser chosen={new Set()} onChoose={onChange} onConnect={() => undefined} onInOrder={() => undefined} />, { ais: async () => brains });
  fireEvent.click(await screen.findByText(/^Not reachable since/));
  expect(container.querySelector(`[data-answerer="${brains[1].id}"]`)?.textContent).not.toMatch(/Not reachable/);
  await waitFor(() => expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ id: brains[0].id })));
});

const shared = { kind: 'model', machineId: studio, machineName: 'Studio PC', name: 'Painter', callAs: 'model-Painter', payment: 'perUse' } as const;

test('the search for a machine finds what it shares, and choosing that uses it', async () => {
  const onChoose = jest.fn();
  const used = jest.fn();
  const linkedOnly = global.fetch;
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    if (!url.startsWith(`/api/fleet/machines/${studio}/use`)) return linkedOnly(url, init);
    used(JSON.parse(String(init?.body)));
    const body = { kind: 'model', machineId: studio, localId: brains[1].id, name: 'Painter · Studio PC', updated: false };
    return { ok: true, status: 201, headers: new Map([['content-type', 'application/json']]), json: async () => body, text: async () => JSON.stringify(body) };
  }) as unknown as typeof fetch;
  await show(<AnswererChooser chosen={new Set()} onChoose={onChoose} onConnect={() => undefined} onInOrder={() => undefined} />, {
    ais: async () => [brains[0]], sharedByMachines: async () => [shared],
  });
  await screen.findByText(brains[0].displayName!);
  expect(screen.queryByText('Painter · Studio PC')).toBeNull();
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'studio' } });
  expect(await screen.findByText('Costs per use, paid by “Studio PC” · not used here yet')).toBeTruthy();
  fireEvent.click(screen.getByText('Painter · Studio PC'));
  await waitFor(() => expect(onChoose).toHaveBeenCalledWith({ kind: 'ai', id: brains[1].id, name: 'Painter · Studio PC' }));
  expect(used).toHaveBeenCalledWith({ kind: 'model', id: 'model-Painter' });
});

test('the search says when what other machines share cannot be read, unless this person may not see it', async () => {
  const search = async (status: number) => {
    const { unmount } = await show(<AnswererChooser chosen={new Set()} onChoose={() => undefined} onConnect={() => undefined} onInOrder={() => undefined} />, {
      ais: async () => brains, sharedByMachines: async () => { throw Object.assign(new Error('no'), { status }); },
    });
    await screen.findByText(brains[0].displayName!);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'studio' } });
    await screen.findByText(brains[1].displayName!);
    return unmount;
  };
  const words = 'What your other machines share could not be loaded.';
  const leave = await search(500);
  expect(await screen.findByText(words)).toBeTruthy();
  leave();
  await search(403);
  expect(screen.queryByText(words)).toBeNull();
});

test('an app of a machine that is away says so instead of asking for the person', async () => {
  await show(chooser, { apps: async () => [app('notes', laptop), app('mail')] });
  expect(await screen.findByText(/Not reachable since/)).toBeTruthy();
  expect(screen.getAllByText('Needs you on the Apps page')).toHaveLength(1);
});

test('somebody without other machines is never asked about', async () => {
  await show(chooser, { apps: async () => [app('mail')] });
  await screen.findByText('Needs you on the Apps page');
  expect(asked).not.toHaveBeenCalled();
});

const brain = { kind: 'ai', id: brains[0].id, name: 'Brain of Laptop' } as const;

test.each([
  ['an app of this computer that was chosen reaches it', [{ server: 'files' }], /only through apps of this computer that you chose/, false],
  ['an app of this computer that nobody chose for the chat does not', [], /cannot reach this folder/, true],
  ['none of its tools is chosen', [{ server: 'files', tools: [] }], /cannot reach this folder/, true],
  ['only FLUJO’s own app and one of the laptop are chosen', [{ server: 'flujo' }, { server: 'notes' }], /cannot reach this folder/, true],
])('the folder of a chat with an AI of another machine: %s', async (_case, apps, words, offersApps) => {
  const onApps = jest.fn();
  await show(<FolderChooser folder={folder} inHand={{ prepareFolder: async () => false }} works={{ answerer: brain, apps, onApps }} onChange={() => undefined} />, {
    apps: async () => [app('files'), app('flujo'), app('notes', laptop)],
  });
  expect(await screen.findByText(words)).toBeTruthy();
  const choose = screen.queryByRole('button', { name: 'Choose apps' });
  expect(Boolean(choose)).toBe(offersApps);
  if (choose) fireEvent.click(choose);
  expect(onApps).toHaveBeenCalledTimes(offersApps ? 1 : 0);
});

test('an AI of another machine is not said to find the apps of this computer by itself', () => {
  expect(appsWords(false, brain.id)).toEqual({ none: 'chat.setup.appsOfItsMachine', help: 'chat.setup.appsHelpOfItsMachine' });
  expect(appsWords(false, 'gpt').help).toBe('chat.setup.appsHelp');
  expect(appsWords(true, 'writer').help).toBe('chat.setup.appsHelpOfAgent');
});
