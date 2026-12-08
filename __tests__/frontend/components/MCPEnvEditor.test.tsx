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
  }, {}));
});

it('omits a deleted secret row so the backend can remove it', async () => {
  const onSave = jest.fn().mockResolvedValue(undefined);
  render(<EnvEditor serverName="github-test" initialEnv={initialEnv} onSave={onSave} />);
  fireEvent.click(screen.getAllByTitle('mcp.env.remove')[0]);
  fireEvent.click(screen.getByRole('button', { name: 'mcp.env.save' }));
  await waitFor(() => expect(onSave).toHaveBeenCalledWith({ COUNT: initialEnv.COUNT }, {}));
});

describe('global variables (#1509)', () => {
  const stored = {
    FOO: { value: '1', metadata: { isSecret: false } },
    BAR: { value: '2', metadata: { isSecret: false } },
  };

  it('deletes a stored variable whatever the translated title is', async () => {
    const onDelete = jest.fn().mockResolvedValue(undefined);
    render(<EnvEditor serverName="Globale" initialEnv={stored} onSave={jest.fn()} onDelete={onDelete} />);
    fireEvent.click(screen.getAllByTitle('mcp.env.remove')[0]);
    await waitFor(() => expect(onDelete).toHaveBeenCalledWith('FOO'));
  });

  it('sends a renamed row with the name it was stored under', async () => {
    const onSave = jest.fn().mockResolvedValue(undefined);
    const secret = { API_KEY: { value: 'encrypted:x', metadata: { isSecret: true } } };
    render(<EnvEditor serverName="全局" initialEnv={secret} onSave={onSave} onDelete={jest.fn()} />);
    fireEvent.change(screen.getByDisplayValue('API_KEY'), { target: { value: 'API_TOKEN' } });
    fireEvent.click(screen.getByRole('button', { name: 'mcp.env.save' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(
      { API_TOKEN: { value: MASKED_STRING, metadata: { isSecret: true } } },
      { API_TOKEN: 'API_KEY' },
    ));
  });

  it('removing a new row that repeats a stored name leaves the stored one alone', async () => {
    const onDelete = jest.fn().mockResolvedValue(undefined);
    render(<EnvEditor serverName="Global" initialEnv={stored} onSave={jest.fn()} onDelete={onDelete} />);
    fireEvent.click(screen.getByRole('button', { name: 'mcp.env.add' }));
    fireEvent.change(screen.getAllByPlaceholderText('mcp.env.name')[2], { target: { value: 'FOO' } });
    fireEvent.click(screen.getAllByTitle('mcp.env.remove')[2]);
    expect(screen.getAllByPlaceholderText('mcp.env.name')).toHaveLength(2);
    expect(onDelete).not.toHaveBeenCalled();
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
