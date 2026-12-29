import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import EnvEditor from '@/frontend/components/mcp/MCPEnvManager/EnvEditor';
import { MASKED_STRING } from '@/shared/types/constants';

jest.mock('@/frontend/contexts/StorageContext', () => ({ useStorage: () => ({ globalEnvVars: {} }) }));
jest.mock('@/frontend/contexts/I18nContext', () => ({ useI18n: () => ({ t: (key: string, values?: { name?: string }) => values?.name ? `${key} ${values.name}` : key }) }));

const save = () => fireEvent.click(screen.getByRole('button', { name: 'values.save' }));
const choose = (name: string, item: string) => {
  fireEvent.click(screen.getAllByRole('button', { name: `values.more ${name}` })[0]);
  fireEvent.click(screen.getByRole('menuitem', { name: item }));
};

const initialEnv = {
  GITHUB_TOKEN: { value: 'encrypted:synthetic-ciphertext', metadata: { isSecret: true } },
  COUNT: { value: '0', metadata: { isSecret: false } },
};

it('includes an unchanged secret mask in the replacement env map when another field changes', async () => {
  const onSave = jest.fn().mockResolvedValue(undefined);
  render(<EnvEditor serverName="github-test" initialEnv={initialEnv} onSave={onSave} />);
  fireEvent.change(screen.getByDisplayValue('0'), { target: { value: '1' } });
  save();
  await waitFor(() => expect(onSave).toHaveBeenCalledWith({
    GITHUB_TOKEN: { value: MASKED_STRING, metadata: { isSecret: true } },
    COUNT: { value: '1', metadata: { isSecret: false } },
  }, { removed: [], renames: {} }));
});

it('omits a deleted secret row so the backend can remove it', async () => {
  const onSave = jest.fn().mockResolvedValue(undefined);
  render(<EnvEditor serverName="github-test" initialEnv={initialEnv} onSave={onSave} />);
  choose('GITHUB_TOKEN', 'values.remove');
  save();
  await waitFor(() => expect(onSave).toHaveBeenCalledWith({ COUNT: initialEnv.COUNT }, { removed: ['GITHUB_TOKEN'], renames: {} }));
});

it('lets go of what was typed when an earlier version takes its place', () => {
  const onDraft = jest.fn();
  const editor = (count: string) => (
    <EnvEditor serverName="github-test" initialEnv={{ COUNT: { value: count, metadata: { isSecret: false } } }} onDraft={onDraft} onSave={jest.fn()} />
  );
  const { rerender } = render(editor('0'));
  fireEvent.change(screen.getByDisplayValue('0'), { target: { value: '1' } });
  expect(onDraft).toHaveBeenLastCalledWith([expect.objectContaining({ value: '1' })]);
  rerender(editor('0'));
  expect(screen.getByDisplayValue('1')).toBeInTheDocument();
  rerender(editor('7'));
  expect(screen.getByDisplayValue('7')).toBeInTheDocument();
  expect(onDraft).toHaveBeenLastCalledWith(undefined);
});

describe('global variables (#1509)', () => {
  const stored = {
    FOO: { value: '1', metadata: { isSecret: false } },
    BAR: { value: '2', metadata: { isSecret: false } },
  };

  it('saves a removed row as removed and keeps the other unsaved edits on screen', async () => {
    const onSave = jest.fn().mockResolvedValue(undefined);
    render(<EnvEditor serverName="Globale" initialEnv={stored} onSave={onSave} />);
    fireEvent.change(screen.getByDisplayValue('2'), { target: { value: 'changed' } });
    choose('FOO', 'values.remove');
    expect(screen.getByDisplayValue('changed')).toBeInTheDocument();
    save();
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(
      { BAR: { value: 'changed', metadata: { isSecret: false } } },
      { removed: ['FOO'], renames: {} },
    ));
  });

  it('sends a renamed row with the name it was stored under', async () => {
    const onSave = jest.fn().mockResolvedValue(undefined);
    const secret = { API_KEY: { value: 'encrypted:x', metadata: { isSecret: true } } };
    render(<EnvEditor canRename serverName="全局" initialEnv={secret} onSave={onSave} />);
    choose('API_KEY', 'values.rename');
    fireEvent.change(screen.getByDisplayValue('API_KEY'), { target: { value: 'API_TOKEN' } });
    save();
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(
      { API_TOKEN: { value: MASKED_STRING, metadata: { isSecret: true } } },
      { removed: [], renames: { API_TOKEN: 'API_KEY' } },
    ));
  });

  it('removing the stored row of a repeated name saves the new row instead of deleting the name', async () => {
    const onSave = jest.fn().mockResolvedValue(undefined);
    render(<EnvEditor serverName="Global" initialEnv={stored} onSave={onSave} />);
    fireEvent.click(screen.getByRole('button', { name: 'values.add' }));
    fireEvent.change(screen.getByLabelText('values.name'), { target: { value: 'FOO' } });
    fireEvent.change(screen.getByLabelText('values.value'), { target: { value: 'new' } });
    choose('FOO', 'values.remove');
    save();
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(
      { BAR: stored.BAR, FOO: { value: 'new', metadata: { isSecret: false } } },
      { removed: [], renames: {} },
    ));
  });

  it('will not save two rows with the same name', () => {
    const onSave = jest.fn().mockResolvedValue(undefined);
    render(<EnvEditor canRename serverName="github-test" initialEnv={stored} onSave={onSave} />);
    choose('BAR', 'values.rename');
    fireEvent.change(screen.getByDisplayValue('BAR'), { target: { value: 'FOO' } });
    expect(screen.getByText('values.duplicateName')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'values.save' })).toBeDisabled();
  });

  it('will not drop a value that has no name', () => {
    render(<EnvEditor serverName="github-test" initialEnv={{}} onSave={jest.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'values.add' }));
    fireEvent.change(screen.getByLabelText('values.value'), { target: { value: 'secret' } });
    expect(screen.getByText('values.nameNeeded')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'values.save' })).toBeDisabled();
  });

  it('keeps a stored secret ready to save when shown openly and then renamed to a secret name', async () => {
    const onSave = jest.fn().mockResolvedValue(undefined);
    const secret = { PLAIN_NAME: { value: 'encrypted:x', metadata: { isSecret: true } } };
    render(<EnvEditor canRename serverName="Global" initialEnv={secret} onSave={onSave} />);
    choose('PLAIN_NAME', 'values.showOpenly');
    expect(screen.getByText('values.typeAgain')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'values.save' })).toBeDisabled();

    choose('PLAIN_NAME', 'values.rename');
    fireEvent.change(screen.getByDisplayValue('PLAIN_NAME'), { target: { value: 'NEW_SECRET' } });
    expect(screen.queryByText('values.typeAgain')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'values.save' })).not.toBeDisabled();
    save();
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(
      { NEW_SECRET: { value: MASKED_STRING, metadata: { isSecret: true } } },
      { removed: [], renames: { NEW_SECRET: 'PLAIN_NAME' } },
    ));
  });
});
