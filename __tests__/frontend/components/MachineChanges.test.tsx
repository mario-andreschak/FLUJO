import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import MachineChangeMark from '@/frontend/components/MachineChanges/MachineChangeMark';
import MachineChangesList from '@/frontend/components/MachineChanges/MachineChangesList';
import { differingLines, fieldName } from '@/frontend/components/MachineChanges/changeWords';
import { useAfterMachineChangeUndone } from '@/frontend/components/MachineChanges/machineChanges';
import { eventLine } from '@/frontend/components/Fleet/problemWords';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import { translate } from '@/frontend/i18n/messages';
import type { ChangedLine } from '@/shared/types/earlierFiles';
import { changedFile } from '../../helpers/changedFile';
import type { FleetEvent, MachineChangeDetail, MachineChangeView } from '@/shared/types/fleet';

const change = (extra: Partial<MachineChangeView> = {}): MachineChangeView => ({
  id: `agent-${'a'.repeat(40)}`, revision: 'shown-revision', kind: 'agent', itemId: 'a1', name: 'Writer', what: 'changed',
  by: [{ machineId: 'm_abcdefghijklmnopqrstuvwxyz', name: 'Studio PC', at: Date.now() }], ...extra,
});
const detail = (extra: Partial<MachineChangeDetail> = {}): MachineChangeDetail => ({
  ...change(), canUndo: true, values: [{ step: 'Write', field: 'properties.promptTemplate', before: 'same\nmine\nend', after: 'same\ntheirs\nend' }], ...extra,
});

let changes: MachineChangeView[];
let shown: MachineChangeDetail;
let post: jest.Mock;

beforeEach(() => {
  changes = [change()];
  shown = detail();
  post = jest.fn(() => ({ status: 200, body: { filesLeft: [] } }));
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    const { status, body } = init?.method === 'POST' ? post(url, JSON.parse(String(init.body)))
      : { status: 200, body: String(url).endsWith('/changes') ? { changes } : shown };
    return { ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) };
  }) as unknown as typeof fetch;
});

const added = (text: string, number = 1): ChangedLine => ({ kind: 'added', text, number });
const removed = (text: string, number = 1): ChangedLine => ({ kind: 'removed', text, number });

const show = (node: React.ReactNode) => render(<I18nProvider>{node}</I18nProvider>);

it('says that the work of the other machine still goes on, until it has ended', async () => {
  const files = { id: `files-${'b'.repeat(40)}`, kind: 'files', itemId: 'C:/garden', name: 'garden' } as const;
  changes = [change({ ...files, goesOn: true })];
  shown = detail({ ...files, goesOn: true, values: [], files: [] });
  const view = show(<MachineChangesList onNotice={jest.fn()} />);
  fireEvent.click(await screen.findByText(/^Changed by Studio PC, .* · still at work$/));
  expect(await screen.findByText(/^The work of Studio PC, or a program it started here, still goes on\./)).toBeInTheDocument();
  view.unmount();
  shown = detail({ ...files, values: [], files: [] });
  show(<MachineChangesList onNotice={jest.fn()} />);
  fireEvent.click(await screen.findByText(/still at work$/));
  await waitFor(() => expect(screen.queryByText(/still goes on/)).toBeNull());
});

describe('the mark on a card', () => {
  it('names the machine, shows the difference and takes it back with one click, then lets the page load again', async () => {
    const reload = jest.fn();
    const Page = () => { useAfterMachineChangeUndone('agent', reload); return <MachineChangeMark kind="agent" itemId="a1" />; };
    const cardClicked = jest.fn();
    show(<div onClick={cardClicked}><Page /></div>);
    fireEvent.click(await screen.findByRole('button', { name: /^Changed by Studio PC, / }));

    const dialog = await screen.findByRole('dialog', { name: 'Agent "Writer"' });
    const difference = await within(dialog).findByRole('group', { name: 'Write · Instructions' });
    expect([...difference.querySelectorAll('pre')].map(box => box.textContent)).toEqual(['…\nmine\n…', '…\ntheirs\n…']);

    changes = [];
    fireEvent.click(within(dialog).getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: /Studio PC/ })).toBeNull());
    expect(post).toHaveBeenCalledWith(`/api/fleet/changes/${change().id}`, { action: 'undo', revision: 'shown-revision' });
    expect(reload).toHaveBeenCalledTimes(1);
    expect(cardClicked).not.toHaveBeenCalled();
  });

  it('is not there for an item nobody else changed, and goes away once the person saved the item', async () => {
    show(<><MachineChangeMark kind="agent" itemId="a1" /><MachineChangeMark kind="agent" itemId="other" /><MachineChangeMark kind="model" itemId="a1" /></>);
    expect(await screen.findAllByRole('button')).toHaveLength(1);
    changes = [];
    act(() => { window.dispatchEvent(new Event('flujo:models-changed')); });
    await waitFor(() => expect(screen.queryByRole('button')).toBeNull());
  });

  it('keeps an old mark after a failed local-change refresh, then retries until it is current', async () => {
    show(<MachineChangeMark kind="agent" itemId="a1" />);
    await screen.findByRole('button');
    changes = [];
    (global.fetch as jest.Mock).mockRejectedValueOnce(new Error('offline'));
    act(() => { window.dispatchEvent(new Event('flujo:models-changed')); });
    expect(await screen.findByText('FLUJO could not check this change again. It may be out of date. FLUJO will try again by itself.', {}, { timeout: 3_000 })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('button')).toBeNull(), { timeout: 3_000 });
    expect(screen.queryByText(/may be out of date/)).toBeNull();
  });

  it('keeps it also while the difference cannot be read', async () => {
    const read = global.fetch;
    global.fetch = jest.fn((url: string, init?: RequestInit) => (
      init?.method === 'POST' || url.endsWith('/changes') ? read(url, init) : Promise.reject(new Error('offline')))) as unknown as typeof fetch;
    show(<MachineChangeMark kind="agent" itemId="a1" />);
    fireEvent.click(await screen.findByRole('button'));
    fireEvent.click(await screen.findByRole('button', { name: 'Keep it' }));
    await waitFor(() => expect(post).toHaveBeenCalledWith(`/api/fleet/changes/${change().id}`, { action: 'keep', revision: change().revision }));
  });

  it('says why an undo failed and lets the person try again', async () => {
    post.mockReturnValueOnce({ status: 409, body: { problem: { code: 'MACHINE_BUSY', message: '"Writer" is working right now.', at: '' } } });
    show(<MachineChangeMark kind="agent" itemId="a1" />);
    fireEvent.click(await screen.findByRole('button'));
    const undo = await screen.findByRole('button', { name: 'Undo' });
    await waitFor(() => expect(undo).toBeEnabled());
    fireEvent.click(undo);
    expect(await screen.findByText('FLUJO couldn’t put this back.')).toBeInTheDocument();
    expect(screen.getByText('"Writer" is working right now.')).toBeInTheDocument();
    await waitFor(() => expect(undo).toBeEnabled());
  });
});

describe('the list on the Fleet page', () => {
  it('shows deleted items and folders too, and offers no undo when the earlier files are gone', async () => {
    const folder = change({ id: `files-${'b'.repeat(40)}`, kind: 'files', itemId: '/work/site', name: 'site' });
    changes = [change({ what: 'deleted' }), folder];
    shown = { ...folder, values: [], canUndo: false, files: [] };
    const onNotice = jest.fn();
    show(<MachineChangesList onNotice={onNotice} />);
    expect(await screen.findByText('Changed by other machines (2)')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Agent "Writer".*Deleted by Studio PC/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Files in "site"/ }));
    expect(await screen.findByText(/no longer has these files/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Undo' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Keep it' }));
    await waitFor(() => expect(onNotice).toHaveBeenCalledWith('"site" stays as it is.'));
  });

  it('names the files that could not be put back, and tries them again', async () => {
    const folder = change({ id: `files-${'b'.repeat(40)}`, kind: 'files', itemId: '/work/site', name: 'site' });
    changes = [folder];
    shown = { ...folder, values: [], canUndo: true, files: [changedFile('page.html', { added: 1, removed: 1 })].map(file => ({ ...file, lines: [removed('old'), added('new')] })) };
    const onNotice = jest.fn();
    show(<MachineChangesList onNotice={onNotice} />);
    fireEvent.click(await screen.findByRole('button', { name: /Files in "site"/ }));
    await screen.findByText('old');
    post.mockReturnValueOnce({ status: 200, body: { filesLeft: ['plan.docx'] } });
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(await screen.findByText(/^These files could not be put back: plan\.docx\. Another program/)).toBeInTheDocument();
    expect(onNotice).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(onNotice).toHaveBeenCalledWith('"site" is back to how it was.'));
    expect(post).toHaveBeenCalledTimes(2);
  });

  it('shows each file with what an undo does to it, and a very long difference piece by piece', async () => {
    const folder = change({ id: `files-${'b'.repeat(40)}`, kind: 'files', itemId: '/work/site', name: 'site' });
    changes = [folder];
    shown = { ...folder, values: [], canUndo: true, files: [
      { ...changedFile('long.txt', { added: 1_000 }), lines: Array.from({ length: 1_000 }, (_, index) => added(`line ${index + 1}`, index + 1)) },
      { ...changedFile('new.html', { kind: 'moved', from: 'old.html', isChangedSince: true }), lines: [] },
      { ...changedFile('photo.jpg', { isUnsure: true, canComeBack: false }), lines: [], noLines: 'binary' },
    ] };
    show(<MachineChangesList onNotice={jest.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: /Files in "site"/ }));
    await screen.findByText('line 400');
    expect(screen.queryByText('line 401')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show more (600)' }));
    expect(screen.getByText('line 800')).toBeInTheDocument();
    expect(screen.getByText('Moved · Before: old.html · Changed again since then, not by this work.')).toBeInTheDocument();
    expect(screen.getByText('stays as it is, because you may have changed it yourself · FLUJO does not keep how it was before.')).toBeInTheDocument();
    expect(screen.getByText('This file is not a text, so its differences cannot be shown.')).toBeInTheDocument();
    expect(screen.getByText(/before that work first touched it/)).toBeInTheDocument();
  });

  it('takes no room when nothing was changed', async () => {
    changes = [];
    const { container } = show(<MachineChangesList onNotice={jest.fn()} />);
    await waitFor(() => expect(global.fetch).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });
});

describe('the words', () => {
  const t = (key: Parameters<typeof translate>[1], values?: Parameters<typeof translate>[2]) => translate('de', key, values);

  it('names fields plainly, and keeps the name of a variable', () => {
    expect(fieldName('properties.promptTemplate', t)).toBe('Anweisungen');
    expect(fieldName('env.GITHUB_TOKEN.value', t)).toBe('GITHUB_TOKEN');
    expect(fieldName('maxTurns', t)).toBe('Höchstens so viele Runden');
    expect(fieldName('someNewValue', t)).toBe('Some new value');
    expect(fieldName('constructor', t)).toBe('Constructor');
  });

  it('cuts only the lines both texts share', () => {
    expect(differingLines({ field: 'x', before: 'a\nb', after: 'a\nb\nc' })).toEqual({ before: '…', after: '…\nc' });
    expect(differingLines({ field: 'x', before: 'a', after: null })).toMatchObject({ before: 'a', after: null });
  });

  it('writes the activity line in the person\'s language', () => {
    const event = { id: '1', at: '', kind: 'change', text: 'Studio PC changed the agent "Writer"', changed: { kind: 'agent', what: 'changed', name: 'Writer' } } as FleetEvent;
    expect(eventLine(event, 'Studio PC', t, 'de', () => '')).toBe('Studio PC hat geändert: Agent „Writer“');
  });
});
