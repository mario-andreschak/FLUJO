import { encodeNdjsonLine } from '@/shared/utils/ndjson';
import { prepareRepository, runRepositoryCommand } from '@/frontend/services/mcp/repository';

/** A Response-like object whose body streams the given NDJSON events. */
function streamingResponse(events: unknown[]): Response {
  const encoder = new TextEncoder();
  const chunks = events.map((e) => encoder.encode(encodeNdjsonLine(e)));
  let i = 0;
  return {
    ok: true,
    body: {
      getReader: () => ({
        read: async () =>
          i < chunks.length ? { value: chunks[i++], done: false } : { value: undefined, done: true },
        releaseLock: () => undefined,
      }),
    },
  } as unknown as Response;
}

/** A Response-like object with no streamable body. */
function jsonResponse(body: unknown): Response {
  return {
    ok: true,
    body: null,
    json: async () => body,
  } as unknown as Response;
}

const run = (step: 'install' | 'build', onOutput: (chunk: string) => void = () => undefined, signal?: AbortSignal) =>
  runRepositoryCommand(step, { folder: 'mcp-servers/srv', command: `npm run ${step}`, onOutput, signal });

const bodyOf = (call: [string, RequestInit]) => JSON.parse(call[1].body as string);

describe('the commands of a downloaded app', () => {
  afterEach(() => jest.restoreAllMocks());

  it('passes on the output as it arrives', async () => {
    const fetchMock = jest.fn(async (..._call: [string, RequestInit]) => streamingResponse([
      { type: 'status', phase: 'running', message: 'Executing: npm install\n' },
      { type: 'stdout', data: 'added 10 packages\n' },
      { type: 'stderr', data: 'npm warn deprecated\n' },
      { type: 'result', success: true, commandOutput: 'added 10 packages\nnpm warn deprecated\n' },
    ]));
    global.fetch = fetchMock as unknown as typeof fetch;
    const chunks: string[] = [];
    expect(await run('install', chunk => chunks.push(chunk))).toEqual({ success: true, output: 'added 10 packages\nnpm warn deprecated\n' });
    expect(chunks).toEqual(['added 10 packages\n', 'npm warn deprecated\n']);
    expect(bodyOf(fetchMock.mock.calls[0])).toEqual({ action: 'install', savePath: 'mcp-servers/srv', installCommand: 'npm run install' });
  });

  it('says what a failed command wrote', async () => {
    global.fetch = jest.fn(async () => streamingResponse([
      { type: 'stdout', data: 'compiling...\n' },
      { type: 'result', success: false, error: 'exit code 1', commandOutput: 'compiling...\nerror TS1\n' },
    ])) as unknown as typeof fetch;
    expect(await run('build')).toEqual({ success: false, output: 'compiling...\nerror TS1\n' });
  });

  it('runs a command only once, also without a readable answer', async () => {
    const fetchMock = jest.fn().mockResolvedValueOnce(jsonResponse({}));
    global.fetch = fetchMock as unknown as typeof fetch;
    expect((await run('install')).success).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('ends the command when the person stops it', async () => {
    const stop = new AbortController();
    global.fetch = jest.fn((_url, init?: RequestInit) => new Promise((_resolve, reject) => {
      init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason));
    })) as unknown as typeof fetch;
    const install = run('install', undefined, stop.signal);
    stop.abort();
    await expect(install).resolves.toMatchObject({ success: false, cancelled: true });
  });
});

describe('prepareRepository', () => {
  afterEach(() => jest.restoreAllMocks());

  const readme = '```json\n{"mcpServers":{"notes":{"command":"node","args":["dist/index.js"]}}}\n```';
  const packageJson = JSON.stringify({ name: 'notes', scripts: { build: 'tsc' }, main: 'dist/index.js' });

  function repositoryWith(results: Record<string, unknown>) {
    const actions: string[] = [];
    global.fetch = jest.fn(async (_url: string, init: RequestInit) => {
      const { action, savePath } = JSON.parse(init.body as string) as { action: string; savePath: string };
      if (action !== 'readFile') actions.push(action);
      if (action === 'clone') return { ok: true, json: async () => ({ relativePath: savePath, envExample: '# keys\nNOTES_URL=https://a.example/?x=1\n' }) };
      if (action === 'readFile') {
        const content = savePath.endsWith('README.md') ? readme : savePath.endsWith('package.json') ? packageJson : undefined;
        return { ok: content !== undefined, json: async () => ({ success: content !== undefined, content }) };
      }
      return streamingResponse([{ type: 'result', ...(results[action] as object) }]);
    }) as unknown as typeof fetch;
    return actions;
  }

  it('downloads, installs and builds an app and says how it starts', async () => {
    const actions = repositoryWith({ install: { success: true }, build: { success: true } });
    const steps: string[] = [];
    const answer = await prepareRepository('https://github.com/acme/notes', { onStep: step => steps.push(step), onOutput: () => undefined });
    expect(answer).toMatchObject({
      isReady: true,
      config: {
        name: 'notes',
        command: 'node',
        rootPath: 'mcp-servers/acme-notes',
        env: { NOTES_URL: 'https://a.example/?x=1' },
        source: { type: 'github', repositoryUrl: 'https://github.com/acme/notes' },
      },
    });
    expect(actions).toEqual(['clone', 'install', 'build']);
    expect(steps).toEqual(['download', 'install', 'build']);
  });

  it('takes the one app a link into a folder of the repository leads to', async () => {
    repositoryWith({ install: { success: true }, build: { success: true } });
    const answer = await prepareRepository('https://github.com/acme/apps/tree/next/src/notes', { onStep: () => undefined, onOutput: () => undefined });
    expect(bodyOf((global.fetch as jest.Mock).mock.calls[0])).toMatchObject({ repoUrl: 'https://github.com/acme/apps.git', savePath: 'mcp-servers/acme-apps@next', branch: 'next' });
    expect(answer.config).toMatchObject({
      name: 'notes',
      rootPath: 'mcp-servers/acme-apps@next/src/notes',
      source: { repositoryUrl: 'https://github.com/acme/apps', subdirectory: 'src/notes' },
    });
  });

  it('keeps what it found when the installation fails', async () => {
    const actions = repositoryWith({ install: { success: false, commandOutput: 'npm ERR! 404' } });
    const answer = await prepareRepository('https://github.com/acme/notes', { onStep: () => undefined, onOutput: () => undefined });
    expect(answer).toMatchObject({ isReady: false, output: 'npm ERR! 404', config: { command: 'node' } });
    expect(actions).toEqual(['clone', 'install']);
  });
});
