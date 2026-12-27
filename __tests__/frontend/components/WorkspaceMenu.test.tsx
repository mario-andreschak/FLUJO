import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { translate } from '@/frontend/i18n/messages';
import WorkspaceMenu from '@/frontend/components/WorkspaceMenu';
import { RequestError } from '@/frontend/utils/request';
import { showDetails } from '../../helpers/showDetails';

const selectWorkspace = jest.fn();
const createWorkspace = jest.fn(async (_name: string) => undefined);
const editWorkspace = jest.fn(async (_name: string, _change: { title?: string; roots?: string[] }) => undefined);
const removeWorkspace = jest.fn(async (_name: string) => undefined);
let mockMay: string[] | undefined;
let mockOwner: object | undefined;
const readAgain = jest.fn(async () => undefined);

jest.mock('@/frontend/hooks/useWorkspaces', () => ({
  useWorkspaces: () => ({
    workspaces: [
      { name: 'default-workspace', color: '#6656E8', isDefault: true, roots: [] },
      { name: 'research', color: '#10A8C3', isDefault: false, roots: ['/projects/research', '/projects/notes'], may: mockMay, owner: mockOwner },
      { name: 'research-2', title: 'research', color: '#10A8C4', isDefault: false, roots: [] },
    ],
    selected: 'research',
    select: selectWorkspace,
    create: createWorkspace,
    edit: editWorkspace,
    remove: removeWorkspace,
    refresh: readAgain,
  }),
}));

const onSwitch = jest.fn();

function openMenu() {
  render(<WorkspaceMenu onSwitch={onSwitch} />);
  fireEvent.click(screen.getByRole('button', { name: 'Current workspace: research' }));
}

const openSheet = (name: string) => {
  openMenu();
  fireEvent.click(screen.getByRole('button', { name }));
  return screen.getByRole('dialog', { name: name.split(':')[0] });
};

describe('the menu of the workspaces', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockMay = undefined;
    mockOwner = undefined;
  });

  it('offers a new name and deleting only to a person who may do it there', () => {
    mockMay = ['read', 'edit', 'run'];
    openMenu();
    expect(screen.getByRole('button', { name: 'Name and folders: research (research-2)' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Name and folders: research' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete: research' })).not.toBeInTheDocument();
  });

  it.each([
    [{ kind: 'me', id: 'u1', name: 'Mario' }, 'Only you', undefined],
    [{ kind: 'person', id: 'u2', name: 'Eva' }, 'Only Eva', 'It belongs to Eva, with everything inside. Eva is told, and it can be brought back for 30 days.'],
    [{ kind: 'team', id: 't1', name: 'office' }, 'Team office', 'It belongs to the team office, with everything inside. Nobody there can open it then. It can be brought back for 30 days.'],
  ])('says whose a workspace is, and asks before the one of somebody else is deleted', async (owner, whose, question) => {
    mockOwner = owner;
    openMenu();
    expect(within(screen.getByRole('list', { name: 'Workspaces' })).getAllByRole('listitem')[1]).toHaveTextContent(`research${whose}`);
    fireEvent.click(screen.getByRole('button', { name: 'Delete: research' }));
    if (question) {
      expect(await screen.findByRole('dialog', { name: 'Delete research?' })).toHaveTextContent(question);
      expect(removeWorkspace).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    }
    await waitFor(() => expect(removeWorkspace).toHaveBeenCalledWith('research'));
  });

  it('calls the first one by a name people understand, tells equal names apart and never offers to delete the first', () => {
    openMenu();
    const list = screen.getByRole('list', { name: 'Workspaces' });
    expect(within(list).getAllByRole('listitem').map(item => item.textContent)).toEqual([
      'Main workspace', 'research', 'research (research-2)',
    ]);
    expect(screen.getByRole('button', { name: 'research' })).toHaveAttribute('aria-current', 'true');
    expect(screen.getAllByRole('button', { name: /^Delete: / }).map(button => button.getAttribute('aria-label')))
      .toEqual(['Delete: research', 'Delete: research (research-2)']);
  });

  it('reads the names again when it opens, and switches', () => {
    openMenu();
    expect(readAgain).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Main workspace' }));
    expect(selectWorkspace).toHaveBeenCalledWith('default-workspace');
    expect(onSwitch).toHaveBeenCalled();
  });

  it('creates one that needs no more than a name', async () => {
    const sheet = openSheet('New workspace');
    expect(within(sheet).getByRole('button', { name: 'Create' })).toBeDisabled();
    fireEvent.change(within(sheet).getByLabelText('Name'), { target: { value: ' team a ' } });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(createWorkspace).toHaveBeenCalledWith('team a'));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('saves a name when the field is left, without the folders and without a button', async () => {
    const field = within(openSheet('Name and folders: Main workspace')).getByLabelText('Name');
    fireEvent.change(field, { target: { value: 'research' } });
    fireEvent.blur(field);
    await waitFor(() => expect(editWorkspace).toHaveBeenCalledWith('default-workspace', { title: 'research' }));
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
  });

  it('saves a name with the Enter key', async () => {
    const field = within(openSheet('Name and folders: research')).getByLabelText('Name');
    fireEvent.change(field, { target: { value: 'Kunden' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    await waitFor(() => expect(editWorkspace).toHaveBeenCalledWith('research', { title: 'Kunden' }));
  });

  it('leaves a name alone while it is typed, also after a pause with a space at its end', async () => {
    jest.useFakeTimers();
    try {
      const field = within(openSheet('Name and folders: research')).getByLabelText('Name');
      fireEvent.change(field, { target: { value: 'Kunden ' } });
      await act(async () => { await jest.advanceTimersByTimeAsync(3_000); });
      expect(editWorkspace).not.toHaveBeenCalled();
      expect(field).toHaveValue('Kunden ');
      fireEvent.change(field, { target: { value: 'Kunden 2027' } });
      await act(async () => { fireEvent.blur(field); });
      expect(editWorkspace.mock.calls).toEqual([['research', { title: 'Kunden 2027' }]]);
    } finally {
      jest.useRealTimers();
    }
  });

  it('says that a name is needed, and has the old one again when the field was left empty', async () => {
    const sheet = openSheet('Name and folders: research');
    fireEvent.change(within(sheet).getByLabelText('Name'), { target: { value: '' } });
    expect(within(sheet).getByLabelText('Name')).toBeInvalid();
    expect(within(sheet).getByText('It needs a name.')).toBeInTheDocument();
    fireEvent.click(within(sheet).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    const leaving = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(leaving);
    expect(leaving.defaultPrevented).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Current workspace: research' }));
    fireEvent.click(screen.getByRole('button', { name: 'Name and folders: research' }));
    expect(screen.getByLabelText('Name')).toHaveValue('research');
    expect(editWorkspace).not.toHaveBeenCalled();
  });

  it('takes a folder out at once and leaves the name alone', async () => {
    const sheet = openSheet('Name and folders: research');
    fireEvent.click(within(sheet).getByRole('button', { name: 'Take the folder out: /projects/research' }));
    await waitFor(() => expect(editWorkspace).toHaveBeenCalledWith('research', { roots: ['/projects/notes'] }));
  });

  it('keeps what was typed when FLUJO says no, and says why', async () => {
    editWorkspace.mockRejectedValueOnce(new RequestError('That name is too long.', 400));
    const field = within(openSheet('Name and folders: research')).getByLabelText('Name');
    fireEvent.change(field, { target: { value: 'much too long' } });
    await act(async () => { fireEvent.blur(field); });
    expect(await screen.findByText(/^Not saved\./)).toBeInTheDocument();
    await showDetails();
    expect(screen.getByText('That name is too long.')).toBeInTheDocument();
    expect(field).toHaveValue('much too long');
  });

  it('deletes at once and brings it back with "Undo"', async () => {
    openMenu();
    fireEvent.click(screen.getByRole('button', { name: 'Delete: research (research-2)' }));
    await waitFor(() => expect(removeWorkspace).toHaveBeenCalledWith('research-2'));
    global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ ok: true }) }) as Response);
    readAgain.mockClear();
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(readAgain).toHaveBeenCalled());
    expect(jest.mocked(global.fetch).mock.calls).toEqual([['/api/workspaces/deleted/research-2', expect.objectContaining({ method: 'POST' })]]);
  });

  it('offers no "Undo" for the workspace of this window: a page over everything else does', async () => {
    openMenu();
    fireEvent.click(screen.getByRole('button', { name: 'Delete: research' }));
    await waitFor(() => expect(readAgain).toHaveBeenCalled());
    expect(removeWorkspace).toHaveBeenCalledWith('research');
    expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
  });

  it('says why when it is still there', async () => {
    removeWorkspace.mockRejectedValueOnce(new RequestError({ error: 'ENOSPC', code: 'disk-full' }, 500));
    openMenu();
    fireEvent.click(screen.getByRole('button', { name: 'Delete: research' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(`The workspace is still there. ${translate('en', 'problem.disk-full')}`);
  });

  it('shows what was deleted and brings it back from there', async () => {
    const entry = { id: 'workspace~garden', kind: 'workspace', itemId: 'garden', label: 'Garden', deletedAt: Date.now(), expiresAt: Date.now() + 86_400_000 };
    let kept = [entry];
    global.fetch = jest.fn(async (_address, init) => {
      if (init?.method === 'POST') kept = [];
      return { ok: true, status: 200, json: async () => (init?.method === 'POST' ? { ok: true } : kept) } as Response;
    });
    openMenu();
    fireEvent.click(screen.getByRole('button', { name: 'Recently deleted' }));
    expect(await screen.findByText('Garden')).toBeInTheDocument();
    readAgain.mockClear();
    fireEvent.click(screen.getByRole('button', { name: /^Restore/ }));
    await waitFor(() => expect(readAgain).toHaveBeenCalled());
  });
});
