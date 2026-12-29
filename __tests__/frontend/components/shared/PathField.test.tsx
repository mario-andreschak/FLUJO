/** @jest-environment ./jest.environment.jsdom.cjs */
import '@testing-library/jest-dom';
import { useState } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import PathField from '@/frontend/components/shared/PathField';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import { answerOf, letTheBrowserMeasure } from '../../../helpers/browserParts';

beforeAll(letTheBrowserMeasure);

function Harness({ initial, chooses = 'both' }: { initial: string; chooses?: 'folder' | 'file' | 'both' }) {
  const [value, setValue] = useState(initial);
  return (
    <I18nProvider>
      <PathField several chooses={chooses} label="Arguments" value={value} onChange={setValue} />
    </I18nProvider>
  );
}

describe('PathField and FolderPicker initial folder resolution', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
  });

  test('opens the parent folder of a script argument without requesting the file itself as a folder', async () => {
    const requested: string[] = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      requested.push(url);
      return answerOf({
        path: '/work/tools',
        parent: '/work',
        home: '/home/person',
        sep: '/',
        drives: [],
        entries: [{ name: 'server.mjs', path: '/work/tools/server.mjs', isDirectory: false }],
      });
    }) as typeof fetch;

    render(<Harness initial="/work/tools/server.mjs" />);
    fireEvent.click(screen.getByRole('button', { name: 'Choose… Arguments' }));

    expect(await screen.findByText('server.mjs')).toBeInTheDocument();
    expect(requested).toEqual(['/api/browse?path=%2Fwork%2Ftools']);
  });

  test('opens the home folder directly when the last argument is a command-line flag', async () => {
    const requested: string[] = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      requested.push(url);
      return answerOf({
        path: '/home/person',
        parent: '/home',
        home: '/home/person',
        sep: '/',
        drives: [],
        entries: [{ name: 'projects', path: '/home/person/projects', isDirectory: true }],
      });
    }) as typeof fetch;

    render(<Harness initial={'-y\n--stdio'} />);
    fireEvent.click(screen.getByRole('button', { name: 'Choose… Arguments' }));

    expect(await screen.findByText('projects')).toBeInTheDocument();
    expect(requested).toEqual(['/api/browse']);
  });

  test('falls back to the parent folder instead of home when an extensionless path is a file', async () => {
    const requested: string[] = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      requested.push(url);
      if (url === '/api/browse?path=%2Fusr%2Flocal%2Fbin%2Frunner') {
        return answerOf({ error: 'This path is not a folder' }, 400);
      }
      return answerOf({
        path: '/usr/local/bin',
        parent: '/usr/local',
        home: '/home/person',
        sep: '/',
        drives: [],
        entries: [{ name: 'runner', path: '/usr/local/bin/runner', isDirectory: false }],
      });
    }) as typeof fetch;

    render(<Harness initial="/usr/local/bin/runner" />);
    fireEvent.click(screen.getByRole('button', { name: 'Choose… Arguments' }));

    await waitFor(() => expect(screen.getByText('runner')).toBeInTheDocument());
    expect(requested).toEqual([
      '/api/browse?path=%2Fusr%2Flocal%2Fbin%2Frunner',
      '/api/browse?path=%2Fusr%2Flocal%2Fbin',
    ]);
  });
});
