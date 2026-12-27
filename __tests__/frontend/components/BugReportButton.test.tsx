import '@testing-library/jest-dom';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import BugReportButton from '@/frontend/components/BugReport/BugReportButton';
import { bugReportService } from '@/frontend/services/bugReport';
import { modelService } from '@/frontend/services/model';
import { openGitHubNewIssue } from '@/frontend/utils/openGitHubIssue';
import type { Model } from '@/shared/types/model';

jest.mock('@/frontend/services/model', () => ({ modelService: { loadModels: jest.fn() } }));
jest.mock('@/frontend/services/bugReport', () => ({ bugReportService: { enhance: jest.fn() } }));
jest.mock('@/frontend/utils/openGitHubIssue', () => ({ openGitHubNewIssue: jest.fn() }));
jest.mock('@/frontend/utils/bugReportContext', () => ({
  collectBugReportContext: jest.fn().mockResolvedValue({
    appVersion: '1.0.0', installMode: 'desktop', browser: 'Chrome 140', os: 'Windows', pageUrl: '/chat', timestamp: '2026-07-30T09:44:00Z',
  }),
}));

const opened = openGitHubNewIssue as jest.MockedFunction<typeof openGitHubNewIssue>;
const field = () => screen.getByRole('textbox', { name: 'What went wrong?' });
const write = (value: string) => fireEvent.change(field(), { target: { value } });
const openForm = async (models: Partial<Model>[] = []) => {
  jest.mocked(modelService.loadModels).mockResolvedValue(models as Model[]);
  render(<BugReportButton />);
  fireEvent.click(screen.getByRole('button', { name: 'Report a problem' }));
  await screen.findByRole('button', { name: 'FLUJO adds its version and your system' });
};

beforeEach(() => jest.clearAllMocks());

it('asks one thing, with the cursor in it, and says where the report goes', async () => {
  await openForm();
  expect(screen.getAllByRole('textbox')).toEqual([field()]);
  await waitFor(() => expect(field()).toHaveFocus());
  expect(screen.getByText('The report opens on GitHub. You send it there yourself.')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /Improve with AI/ })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Open on GitHub' })).toBeDisabled();
});

it('shows in plain words what FLUJO adds when somebody wants to know', async () => {
  await openForm();
  expect(screen.queryByText('Windows')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'FLUJO adds its version and your system' }));
  for (const fact of ['FLUJO 1.0.0 (desktop)', 'Windows', 'Chrome 140', '/chat']) expect(screen.getByText(fact)).toBeInTheDocument();
  expect(screen.queryByText(/###|```/)).not.toBeInTheDocument();
});

it('opens the report on GitHub, named after its first line, with what FLUJO adds', async () => {
  await openForm();
  write('  The chat stops\nafter the second answer ');
  fireEvent.click(screen.getByRole('button', { name: 'Open on GitHub' }));
  expect(opened).toHaveBeenCalledWith({ title: 'The chat stops', body: expect.stringMatching(/^The chat stops\nafter the second answer\n\n### Environment[^]*1\.0\.0/), labels: ['bug'] });
});

it('cuts a long first line between two words', async () => {
  await openForm();
  write('The chat stops '.repeat(10));
  fireEvent.click(screen.getByRole('button', { name: 'Open on GitHub' }));
  expect(opened.mock.calls[0][0].title).toMatch(/^The chat stops .* (The|chat|stops)…$/);
});

it.each([{ ctrlKey: true }, { metaKey: true }])('opens it with the keyboard too, but not with Enter alone: %j', async (key) => {
  await openForm();
  fireEvent.keyDown(field(), { key: 'Enter', ...key });
  write('It broke');
  fireEvent.keyDown(field(), { key: 'Enter' });
  expect(opened).not.toHaveBeenCalled();
  fireEvent.keyDown(field(), { key: 'Enter', ...key });
  expect(opened).toHaveBeenCalledTimes(1);
});

it('takes the words, the name and the labels an AI suggests', async () => {
  jest.mocked(bugReportService.enhance).mockResolvedValue({ title: 'Chat stops', body: 'Steps to see it', labels: ['frontend'], enhanced: true });
  await openForm([{ id: 'one', name: 'one' }]);
  write('It broke');
  fireEvent.click(screen.getByRole('button', { name: 'Improve with AI (optional)' }));
  fireEvent.click(screen.getByRole('button', { name: 'Improve with AI' }));
  await waitFor(() => expect(field()).toHaveValue('Steps to see it'));
  fireEvent.click(screen.getByRole('button', { name: 'Open on GitHub' }));
  expect(opened).toHaveBeenCalledWith(expect.objectContaining({ title: 'Chat stops', labels: ['frontend'] }));
});

it('keeps the words of the person when the AI has no suggestion', async () => {
  jest.mocked(bugReportService.enhance).mockResolvedValue({ title: 'x', body: 'x', labels: [], enhanced: false });
  await openForm([{ id: 'one', name: 'one' }]);
  write('It broke');
  fireEvent.click(screen.getByRole('button', { name: 'Improve with AI (optional)' }));
  fireEvent.click(screen.getByRole('button', { name: 'Improve with AI' }));
  expect(await screen.findByText('AI improvement was unavailable; your original text is unchanged.')).toBeInTheDocument();
  expect(field()).toHaveValue('It broke');
});

it('begins empty again after it was closed', async () => {
  await openForm();
  write('It broke');
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  fireEvent.click(screen.getByRole('button', { name: 'Report a problem' }));
  expect(field()).toHaveValue('');
});
