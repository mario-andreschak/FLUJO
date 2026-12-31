/** @jest-environment ./jest.environment.jsdom.cjs */
import '@testing-library/jest-dom';
import { act, configure, fireEvent, screen, waitFor } from '@testing-library/react';
import { __resetWorkspaceSelectionForTests, setSelectedWorkspace } from '@/frontend/utils/workspaceSelection';
import type { McpModelRiskAssessment } from '@/shared/mcpModelRiskAssessment';
import type { McpSecurityReview } from '@/shared/mcpSecurityReview';
import { withMissing } from '../../helpers/missingThings';
import { app } from './AppsPage/app';
import { renderPage } from './AppsPage/appsPage';

jest.mock('next/navigation', () => {
  const { navigationOfTheWindow } = jest.requireActual<typeof import('../navigationOfTheWindow')>('../navigationOfTheWindow');
  let navigation: ReturnType<typeof navigationOfTheWindow> | undefined;
  const get = () => navigation ??= navigationOfTheWindow();
  return {
    useRouter: () => get().useRouter(), usePathname: () => get().usePathname(), useSearchParams: () => get().useSearchParams(),
  };
});
jest.mock('react-markdown', () => ({ __esModule: true, default: ({ children }: { children: string }) => <p>{children}</p> }));
jest.mock('remark-gfm', () => () => undefined);
jest.mock('@/frontend/components/Chat/McpAppFrame', () => () => null);
jest.mock('@/frontend/contexts/AskFlujoContext', () => ({ useAskFlujoPage: jest.fn() }));
jest.mock('@/frontend/contexts/StorageContext', () => ({ useStorage: () => ({ globalEnvVars: {} }) }));

configure({ defaultHidden: true });

const repositoryUrl = 'https://github.com/example/tools';

const securityReport: McpSecurityReview = {
  status: 'partial',
  message: '',
  source: { repositoryUrl, revision: 'a'.repeat(40), digest: 'b'.repeat(64), fileCount: 2, bytes: 420 },
  scanner: { name: 'SkillSpector', version: '2.12.0', imageId: `sha256:${'c'.repeat(64)}`, mode: 'static', dependencyLookup: 'offline' },
  risk: { severity: 'HIGH', score: 70 },
  findings: [{ severity: 'HIGH', category: 'instructions', file: 'README.md', line: 4, message: 'Reads configuration from disk.' }],
  limitations: ['No skill manifest was found.'],
};

const modelAssessment: McpModelRiskAssessment = {
  status: 'assessed',
  model: { id: 'text-b', name: 'Text B' },
  assessment: { score: 15, rationale: 'Reads local configuration files.', flags: ['Check file access permissions.'] },
  source: {
    repositoryUrl,
    revision: 'a'.repeat(40),
    capturedAt: '2026-10-09T20:00:00.000Z',
    evidenceDigest: 'b'.repeat(64),
    repository: { stars: 12, forks: 3, lastCommitAt: '2026-10-08T00:00:00Z', openIssues: 2, closedIssues: 8, openIssueRatio: 0.2 },
    author: { login: 'example', type: 'User', followers: 4, publicRepositories: 6, createdAt: '2020-01-01T00:00:00Z', accountAgeDays: 2000 },
    limitations: ['sampleOnly'],
    fileCount: 2,
    bytes: 500,
  },
};

beforeAll(() => {
  global.IntersectionObserver = class { observe() {} disconnect() {} unobserve() {} } as unknown as typeof IntersectionObserver;
  global.ResizeObserver = class { observe() {} disconnect() {} unobserve() {} } as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView = () => {};
});

beforeEach(() => {
  __resetWorkspaceSelectionForTests();
  window.localStorage.clear();
});

afterEach(() => {
  jest.restoreAllMocks();
  __resetWorkspaceSelectionForTests();
});

it('keeps completed source and model risk checks when the add-app sheet is closed and reopened', async () => {
  let securityCalls = 0;
  let riskCalls = 0;

  const view = renderPage([app('mail')], { address: '/mcp?add=menu' });
  const workspace = window.localStorage.getItem('flujo-ui:workspace')!;

  const installFetch = () => {
    global.fetch = withMissing((async (input: RequestInfo | URL) => {
      const { pathname } = new URL(String(input), 'http://localhost');
      if (pathname === '/api/mcp/security-review/scanner') {
        return { ok: true, status: 200, json: async () => ({ state: 'ready' }) } as Response;
      }
      if (pathname === '/api/mcp/security-review') {
        securityCalls += 1;
        return { ok: true, status: 200, json: async () => ({ success: true, review: securityReport }) } as Response;
      }
      if (pathname === '/api/model') {
        return {
          ok: true,
          status: 200,
          json: async () => [{ id: 'text-b', name: 'Text B', provider: 'anthropic', adapter: 'anthropic', ApiKey: 'masked' }],
        } as Response;
      }
      if (pathname === '/api/mcp/model-risk-assessment') {
        riskCalls += 1;
        return { ok: true, status: 200, json: async () => ({ success: true, review: modelAssessment }) } as Response;
      }
      return { ok: true, status: 200, json: async () => ({ cache: null, servers: [], metadata: {} }) } as Response;
    }) as typeof fetch);
  };
  installFetch();

  const openRepository = async () => {
    const field = await screen.findByRole('textbox', { name: /^What do you need/ });
    fireEvent.change(field, { target: { value: repositoryUrl } });
    fireEvent.keyDown(field, { key: 'Enter' });
    return screen.findByRole('button', { name: 'Check its code first' });
  };

  const fold = await openRepository();
  fireEvent.click(fold);
  await screen.findByRole('button', { name: 'Check the source text' });

  fireEvent.click(screen.getByRole('button', { name: 'Check the source text' }));
  expect(await screen.findByText('Checked: 2 files · 420 bytes')).toBeInTheDocument();
  expect(screen.getByText('Reads configuration from disk.')).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'Ask an AI about the risk' }));
  await screen.findByRole('option', { name: 'Text B' });
  fireEvent.change(screen.getByRole('combobox', { name: 'This AI looks at it' }), { target: { value: 'text-b' } });
  fireEvent.click(screen.getByRole('checkbox', { name: 'Also send some of the source text' }));
  fireEvent.click(screen.getByRole('button', { name: 'Send and ask' }));
  expect(await screen.findByText('Reads local configuration files.')).toBeInTheDocument();
  expect(securityCalls).toBe(1);
  expect(riskCalls).toBe(1);

  fireEvent.click(screen.getByRole('button', { name: 'Check its code first' }));
  expect(screen.queryByText('Checked: 2 files · 420 bytes')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Check its code first' }));
  expect(screen.getByText('Checked: 2 files · 420 bytes')).toBeInTheDocument();
  expect(screen.getByText('Reads local configuration files.')).toBeInTheDocument();

  fireEvent.click(screen.getAllByRole('button', { name: 'Close' })[0]);
  await waitFor(() => expect(window.location.search).toBe(''));
  expect(screen.queryByText('Checked: 2 files · 420 bytes')).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'Add an app' }));
  const reopenedFold = await openRepository();
  expect(reopenedFold).toHaveAttribute('aria-expanded', 'true');

  expect(screen.getByText('Checked: 2 files · 420 bytes')).toBeInTheDocument();
  expect(screen.getByText('Reads configuration from disk.')).toBeInTheDocument();
  expect(screen.getByRole('combobox', { name: 'This AI looks at it' })).toHaveValue('text-b');
  expect(screen.getByRole('checkbox', { name: 'Also send some of the source text' })).toBeChecked();
  expect(screen.getByText('Reads local configuration files.')).toBeInTheDocument();
  expect(securityCalls).toBe(1);
  expect(riskCalls).toBe(1);

  view.unmount();
  renderPage([app('mail')], { address: '/mcp?add=menu' });
  act(() => setSelectedWorkspace(workspace));
  installFetch();
  const remountedFold = await openRepository();
  expect(remountedFold).toHaveAttribute('aria-expanded', 'true');

  expect(screen.getByText('Checked: 2 files · 420 bytes')).toBeInTheDocument();
  expect(screen.getByText('Reads local configuration files.')).toBeInTheDocument();
  expect(securityCalls).toBe(1);
  expect(riskCalls).toBe(1);
});
