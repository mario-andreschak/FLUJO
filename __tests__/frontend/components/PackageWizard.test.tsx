import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import PackageWizard from '@/frontend/components/Packages/PackageWizard';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import { getPackageService } from '@/frontend/services/packages';
import { getRegistryService } from '@/frontend/services/registry';

jest.mock('@/frontend/components/Packages/share/packageParts', () => ({
  ...jest.requireActual('@/frontend/components/Packages/share/packageParts'),
  readParts: async () => ({
    flowIds: [{ id: 'report', label: 'Weekly report' }, { id: 'mail', label: 'Read my mail' }],
    modelIds: [{ id: 'ai', label: 'Claude' }], mcpServerNames: [], plannedExecutionIds: [],
  }),
}));
jest.mock('@/frontend/components/Packages/RegistryAccountSettings', () => ({ __esModule: true, default: () => 'Your account' }));

const privateText = (id: string, excerpt: string, confidence = 'high') => ({
  id, kind: 'path', source: 'heuristic', confidence, excerpt, value: excerpt, location: 'Write', suggestedSecretName: `SECRET_${id.toUpperCase()}`,
});
let build: jest.SpyInstance;

beforeEach(() => {
  jest.spyOn(getPackageService(), 'resolve').mockResolvedValue({
    resolved: {
      flowIds: ['report'], modelIds: ['ai'], mcpServerNames: [], plannedExecutionIds: [], notes: [{ kind: 'app-stays', name: 'notes', why: 'only-here' }],
      autoAdded: [{ type: 'model', id: 'ai', reason: 'used by flow "Weekly report"' }],
    },
    secrets: [], globals: [],
  });
  jest.spyOn(getPackageService(), 'deriveSecrets').mockResolvedValue({
    proposals: [privateText('home', 'C:/Users/anna/reports'), privateText('repo', 'anna/reports', 'low')], warnings: [],
  } as never);
  build = jest.spyOn(getPackageService(), 'build').mockResolvedValue({ ok: true, json: '{"name":"Report"}', problems: [], notes: [] } as never);
  URL.createObjectURL = () => 'blob:package';
  URL.revokeObjectURL = () => undefined;
});
afterEach(() => jest.restoreAllMocks());

const click = async (name: string) => fireEvent.click(await screen.findByRole('button', { name }));
const toTheName = async () => {
  render(<I18nProvider><PackageWizard flowIds={['report']} onClose={() => undefined} /></I18nProvider>);
  await screen.findByRole('checkbox', { name: 'Weekly report' });
  await click('Next');
  await screen.findByRole('checkbox', { name: 'C:/Users/anna/reports' });
  await click('Next');
  await screen.findByRole('textbox', { name: /^Name/ });
};

it('says why something comes along, keeps private texts here and leaves out the doubtful ones', async () => {
  render(<I18nProvider><PackageWizard flowIds={['report']} onClose={() => undefined} /></I18nProvider>);
  expect(await screen.findByRole('checkbox', { name: 'Weekly report' })).toBeChecked();
  expect(screen.queryByRole('checkbox', { name: 'Read my mail' })).toBeNull();
  await click('Other agents');
  expect(await screen.findByRole('checkbox', { name: 'Read my mail' })).not.toBeChecked();
  await click('Next');
  expect(await screen.findByText(/The app “notes” is only on this computer/)).toBeInTheDocument();
  expect(await screen.findByText(/the agent “Weekly report” uses it/)).toBeInTheDocument();
  expect(await screen.findByRole('checkbox', { name: 'C:/Users/anna/reports' })).toBeChecked();
  expect(screen.getByRole('checkbox', { name: 'anna/reports' })).not.toBeChecked();
  fireEvent.change(screen.getByRole('textbox', { name: 'Name that stands in its place' }), { target: { value: 'REPORT_FOLDER' } });
  await click('Next');
  fireEvent.change(await screen.findByRole('textbox', { name: /^Name/ }), { target: { value: 'Report' } });
  await click('Save as a file');
  expect(await screen.findByText(/Saved as Report-1\.0\.0\.flujo-package\.json/)).toBeInTheDocument();
  expect(build.mock.calls[0][2]).toEqual([expect.objectContaining({ id: 'home', suggestedSecretName: 'SECRET_REPORT_FOLDER' })]);
});

it('says at the field that a name is missing and makes nothing', async () => {
  await toTheName();
  const name = screen.getByRole('textbox', { name: /^Name/ });
  expect(name).toHaveValue('Weekly report');
  fireEvent.change(name, { target: { value: '' } });
  await click('Save as a file');
  expect(screen.getByText('A name is needed.')).toBeInTheDocument();
  expect(build).not.toHaveBeenCalled();
});

it('says in a sentence what keeps the file from being made', async () => {
  build.mockResolvedValue({ ok: false, problems: [{ part: { type: 'model', name: 'Claude' }, kind: 'setting', setting: 'maxTurns' }], notes: [] } as never);
  await toTheName();
  await click('Save as a file');
  expect(await screen.findByText(/A setting of “Claude” is not right: maxTurns/)).toBeInTheDocument();
});

it('asks for the account right there when publishing needs it, and keeps what was typed', async () => {
  const publish = jest.spyOn(getRegistryService(), 'publish').mockResolvedValue({ ok: false, code: 'not_authenticated' } as never);
  await toTheName();
  fireEvent.change(screen.getByRole('textbox', { name: /^Name/ }), { target: { value: 'Report' } });
  await click('Publish in the directory');
  expect(await screen.findByText('Sign in below, then publish again.')).toBeInTheDocument();
  expect(screen.getByText('Your account')).toBeInTheDocument();
  publish.mockResolvedValue({ ok: true, name: 'Report', version: '1.0.0' } as never);
  await click('Publish in the directory');
  await waitFor(() => expect(screen.getByText(/Report 1\.0\.0 is in the directory now/)).toBeInTheDocument());
  expect(within(screen.getByRole('dialog')).getByRole('textbox', { name: /^Name/ })).toHaveValue('Report');
});
