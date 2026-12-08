import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import EnvEditor from '@/frontend/components/mcp/MCPEnvManager/EnvEditor';
import { MASKED_STRING } from '@/shared/types/constants';

jest.mock('@/frontend/contexts/StorageContext', () => ({ useStorage: () => ({ globalEnvVars: {} }) }));
jest.mock('@/frontend/contexts/I18nContext', () => ({ useI18n: () => ({ t: (key: string) => key }) }));

const initialEnv = {
  GITHUB_TOKEN: { value: 'encrypted:synthetic-ciphertext', metadata: { isSecret: true } },
  COUNT: { value: '0', metadata: { isSecret: false } },
};

it('includes an unchanged secret mask in the replacement env map when another field changes', async () => {
  const onSave = jest.fn().mockResolvedValue(undefined);
  render(<EnvEditor serverName="github-test" initialEnv={initialEnv} onSave={onSave} />);
  fireEvent.change(screen.getByDisplayValue('0'), { target: { value: '1' } });
  fireEvent.click(screen.getByRole('button', { name: 'mcp.env.save' }));
  await waitFor(() => expect(onSave).toHaveBeenCalledWith({
    GITHUB_TOKEN: { value: MASKED_STRING, metadata: { isSecret: true } },
    COUNT: { value: '1', metadata: { isSecret: false } },
  }, { removed: [], renames: {} }));
});

it('omits a deleted secret row so the backend can remove it', async () => {
  const onSave = jest.fn().mockResolvedValue(undefined);
  render(<EnvEditor serverName="github-test" initialEnv={initialEnv} onSave={onSave} />);
  fireEvent.click(screen.getAllByTitle('mcp.env.remove')[0]);
  fireEvent.click(screen.getByRole('button', { name: 'mcp.env.save' }));
  await waitFor(() => expect(onSave).toHaveBeenCalledWith({ COUNT: initialEnv.COUNT }, { removed: ['GITHUB_TOKEN'], renames: {} }));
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
    fireEvent.click(screen.getAllByTitle('mcp.env.remove')[0]);
    expect(screen.getByDisplayValue('changed')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'mcp.env.save' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(
      { BAR: { value: 'changed', metadata: { isSecret: false } } },
      { removed: ['FOO'], renames: {} },
    ));
  });

  it('sends a renamed row with the name it was stored under', async () => {
    const onSave = jest.fn().mockResolvedValue(undefined);
    const secret = { API_KEY: { value: 'encrypted:x', metadata: { isSecret: true } } };
    render(<EnvEditor serverName="全局" initialEnv={secret} onSave={onSave} />);
    fireEvent.change(screen.getByDisplayValue('API_KEY'), { target: { value: 'API_TOKEN' } });
    fireEvent.click(screen.getByRole('button', { name: 'mcp.env.save' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(
      { API_TOKEN: { value: MASKED_STRING, metadata: { isSecret: true } } },
      { removed: [], renames: { API_TOKEN: 'API_KEY' } },
    ));
  });

  it('removing the stored row of a repeated name saves the new row instead of deleting the name', async () => {
    const onSave = jest.fn().mockResolvedValue(undefined);
    render(<EnvEditor serverName="Global" initialEnv={stored} onSave={onSave} />);
    fireEvent.click(screen.getByRole('button', { name: 'mcp.env.add' }));
    fireEvent.change(screen.getAllByPlaceholderText('mcp.env.name')[2], { target: { value: 'FOO' } });
    fireEvent.change(screen.getAllByPlaceholderText('mcp.env.value')[2], { target: { value: 'new' } });
    fireEvent.click(screen.getAllByTitle('mcp.env.remove')[0]);
    fireEvent.click(screen.getByRole('button', { name: 'mcp.env.save' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(
      { BAR: stored.BAR, FOO: { value: 'new', metadata: { isSecret: false } } },
      { removed: [], renames: {} },
    ));
  });

  it('will not save two rows with the same name', () => {
    const onSave = jest.fn().mockResolvedValue(undefined);
    render(<EnvEditor serverName="github-test" initialEnv={stored} onSave={onSave} />);
    fireEvent.change(screen.getByDisplayValue('BAR'), { target: { value: 'FOO' } });
    expect(screen.getAllByText('mcp.env.duplicateName')).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'mcp.env.save' })).toBeDisabled();
  });

  it('will not drop a value that has no name', () => {
    render(<EnvEditor serverName="github-test" initialEnv={{}} onSave={jest.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'mcp.env.add' }));
    fireEvent.change(screen.getByPlaceholderText('mcp.env.value'), { target: { value: 'secret' } });
    expect(screen.getByText('mcp.env.nameNeeded')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'mcp.env.save' })).toBeDisabled();
  });
});
