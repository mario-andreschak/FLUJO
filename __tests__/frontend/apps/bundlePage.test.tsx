/** @jest-environment jsdom */

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import BundlePage from '@/frontend/components/mcp/page/add/BundlePage';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import type { McpbInstallResult, McpbReview } from '@/shared/types/mcp/mcpb';

const review = (overrides: Partial<McpbReview> = {}): McpbReview => ({
  digest: 'a'.repeat(64),
  manifestName: 'hello-bundle',
  displayName: 'Hello Bundle',
  version: '1.0.0',
  manifestVersion: '0.3',
  description: 'Says hello.',
  author: { name: 'Ada Example' },
  serverType: 'node',
  launch: { command: 'node', args: ['<bundle folder>/server/index.js'], envNames: ['API_KEY'] },
  runtimes: {},
  flujoNodeVersion: '22.23.4',
  platforms: [],
  thisPlatform: 'win32',
  platformSupported: true,
  tools: [{ name: 'hello', description: 'Say hello' }],
  toolsGenerated: false,
  prompts: [],
  promptsGenerated: false,
  privacyPolicies: [],
  userConfig: [
    { key: 'api_key', type: 'string', title: 'API key', description: 'Your key', required: true, sensitive: true, multiple: false },
    { key: 'verbose', type: 'boolean', title: 'Verbose', description: '', required: false, sensitive: false, multiple: false, default: true },
  ],
  signature: { status: 'unsigned' },
  files: { count: 2, packedBytes: 2048, unpackedBytes: 4096 },
  suggestedServerName: 'hello-bundle',
  warnings: [],
  ...overrides,
});
const installed: McpbInstallResult = { installed: true, serverName: 'hello-bundle', upgraded: false, version: '1.0.0' };
const file = new File([new Uint8Array([0x50, 0x4b, 3, 4])], 'hello.mcpb', { type: 'application/zip' });
const signer = {
  name: 'Ada Example', organization: 'Example Tools', issuer: 'Test Root',
  validFrom: '2026-01-01T12:00:00.000Z', validTo: '2030-01-01T12:00:00.000Z', fingerprint: 'AA:BB',
};

const respond = (status: number, body: unknown) => Promise.resolve({ ok: status < 400, status, json: async () => body } as Response);
const fetchMock = jest.fn();
beforeAll(() => { Element.prototype.scrollIntoView = () => {}; });
beforeEach(() => {
  fetchMock.mockReset();
  global.fetch = fetchMock as unknown as typeof fetch;
});

const onAdded = jest.fn(async () => undefined);
async function show(overrides: Partial<McpbReview> = {}) {
  onAdded.mockClear();
  fetchMock.mockImplementationOnce(() => respond(200, review(overrides)));
  render(<I18nProvider><BundlePage file={file} onAdded={onAdded} /></I18nProvider>);
  await screen.findByText('Hello Bundle');
}
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

it('shows what a bundle is and adds it only after a click', async () => {
  await show();
  expect((fetchMock.mock.calls[0][1].body as FormData).get('action')).toBe('review');
  press('What is in it');
  expect(screen.getByText('node <bundle folder>/server/index.js')).toBeInTheDocument();
  const secret = screen.getByLabelText(/^API key/);
  expect(secret).toHaveAttribute('type', 'password');
  fireEvent.change(secret, { target: { value: 'secret-1' } });
  fetchMock.mockImplementationOnce(() => respond(201, installed));
  press('Add');
  await waitFor(() => expect(onAdded).toHaveBeenCalledWith('hello-bundle'));
  const form = fetchMock.mock.calls[1][1].body as FormData;
  expect(form.get('reviewedDigest')).toBe('a'.repeat(64));
  expect(JSON.parse(String(form.get('userConfig')))).toEqual({ api_key: 'secret-1', verbose: true });
});

it('says why a bundle does not work on this computer and offers no button that fails', async () => {
  await show({ platformSupported: false, platforms: ['darwin'] });
  expect(screen.getByText('This bundle is not made for this computer (Windows). It works on: macOS.')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Add' })).not.toBeInTheDocument();
});

it('says what went wrong and marks the field that is at fault', async () => {
  await show();
  fetchMock.mockImplementationOnce(() => respond(400, { error: 'Fill in "API key" before installing.', code: 'missing-config', fields: ['api_key'] }));
  press('Add');
  expect(await screen.findByText(/Fill in "API key" before installing\./)).toBeInTheDocument();
  expect(screen.getByLabelText(/^API key/)).toHaveAttribute('aria-invalid', 'true');
  expect(screen.getByText('The app needs this.')).toBeInTheDocument();
  expect(onAdded).not.toHaveBeenCalled();
});

it('brings an app that is here to the new version and keeps its key', async () => {
  await show({
    version: '2.0.0',
    existing: { serverName: 'hello-bundle', version: '1.0.0', signer: 'Ada Example' },
    warnings: ['signer-changed'],
    userConfig: [{ key: 'api_key', type: 'string', title: 'API key', description: '', required: true, sensitive: true, multiple: false, hasSavedSecret: true }],
  });
  expect(screen.getByText(/Leave empty to keep the saved value\./)).toBeInTheDocument();
  expect(screen.getByText(/The installed version was signed by Ada Example\./)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Update' })).toBeEnabled();
});

it('reads the file again when the first look did not work', async () => {
  fetchMock.mockImplementationOnce(() => respond(503, { error: 'Not now' })).mockImplementationOnce(() => respond(200, review()));
  render(<I18nProvider><BundlePage file={file} onAdded={onAdded} /></I18nProvider>);
  fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
  expect(await screen.findByText('Hello Bundle')).toBeInTheDocument();
});

describe('the signature', () => {
  const note = () => screen.getByTestId('mcpb-signature');

  it('says who signed a checked bundle', async () => {
    await show({ signature: { status: 'signed', signer } });
    expect(note()).toHaveTextContent('Signed by Ada Example (Example Tools).');
    expect(screen.getByRole('button', { name: 'Add' })).toBeEnabled();
  });

  it('does not add a bundle whose signature does not hold up, and says why', async () => {
    await show({ signature: { status: 'invalid', problem: 'expired', signer } });
    expect(note()).toHaveTextContent('The certificate that signed it expired on');
    expect(screen.queryByRole('button', { name: 'Add' })).not.toBeInTheDocument();
  });

  it('adds an unsigned bundle with a note, and does not trust a signer nobody vouches for', async () => {
    await show({ signature: { status: 'unsigned', signer: { ...signer, name: 'Mallory', organization: undefined } } });
    expect(note()).toHaveTextContent('It carries a signature from “Mallory”, but no certificate authority this computer trusts vouches for that name');
    expect(note()).not.toHaveTextContent('Signed by');
    expect(screen.getByRole('button', { name: 'Add' })).toBeEnabled();
  });
});

it('chooses folders and files right below the field, next to typing', async () => {
  await show({ userConfig: [
    { key: 'roots', type: 'directory', title: 'Folders', description: '', required: true, sensitive: false, multiple: true, default: ['/missing'] },
    { key: 'config', type: 'file', title: 'Config file', description: '', required: false, sensitive: false, multiple: false },
  ] });
  fetchMock.mockImplementation((url: string) => {
    const folder = new URL(String(url), 'http://flujo.test').searchParams.get('path') ?? '/home/ada';
    if (folder === '/missing') return respond(400, { error: 'This folder does not exist' });
    return respond(200, {
      path: folder, parent: '/', home: '/home/ada', sep: '/', drives: [],
      entries: [{ name: 'docs', path: `${folder}/docs`, isDirectory: true }, { name: 'settings.json', path: `${folder}/settings.json`, isDirectory: false }],
    });
  });
  const folders = screen.getByLabelText(/^Folders/, { selector: 'textarea' });
  expect(folders).toHaveValue('/missing');
  press('Choose… Folders');
  expect(await screen.findByText('docs')).toBeInTheDocument();
  press('Select this folder');
  await waitFor(() => expect(folders).toHaveValue('/missing\n/home/ada'));
  await waitFor(() => expect(screen.queryByText('docs')).not.toBeInTheDocument());

  press('Choose… Config file');
  fireEvent.click(await screen.findByText('settings.json'));
  await waitFor(() => expect(screen.getByLabelText(/^Config file/)).toHaveValue('/home/ada/settings.json'));
});
