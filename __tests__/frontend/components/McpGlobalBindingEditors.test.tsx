import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import EnvEditor from '@/frontend/components/mcp/MCPEnvManager/EnvEditor';

jest.mock('@/frontend/contexts/StorageContext', () => ({
  useStorage: () => ({ globalEnvVars: { GITHUB_TOKEN: { value: 'encrypted:not-exposed', metadata: { isSecret: true } } } }),
}));

const show = () => {
  const onSave = jest.fn(async () => undefined);
  render(<EnvEditor serverName="github" initialEnv={{ GITHUB_TOKEN: { value: '', metadata: { isSecret: true } } }} onSave={onSave} />);
  return onSave;
};
const isSaved = (onSave: jest.Mock) => waitFor(() => expect(onSave).toHaveBeenCalledWith(
  { GITHUB_TOKEN: { value: '${global:GITHUB_TOKEN}', metadata: { isSecret: true } } }, { removed: [], renames: {} },
));

it('uses a shared value chosen from the menu', async () => {
  const onSave = show();
  fireEvent.click(screen.getByRole('button', { name: 'More for GITHUB_TOKEN' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Use the shared value GITHUB_TOKEN' }));
  expect(screen.getByLabelText('GITHUB_TOKEN')).toHaveValue('Shared value GITHUB_TOKEN');
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await isSaved(onSave);
});

it('recognizes a typed ${global:NAME} and saves it as it is', async () => {
  const onSave = show();
  fireEvent.change(screen.getByLabelText('GITHUB_TOKEN'), { target: { value: '${global:GITHUB_TOKEN}' } });
  expect(screen.getByLabelText('GITHUB_TOKEN')).toHaveValue('Shared value GITHUB_TOKEN');
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await isSaved(onSave);
});
