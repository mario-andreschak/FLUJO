/**
 * Regression tests for repository config auto-detection (parseRepositoryConfig).
 *
 * 1) The README's explicit mcpServers block must take precedence over
 *    language-specific filesystem heuristics, so the GitHub-clone auto-fill and
 *    the Local Server tab's "Parse README" button produce the same config.
 *    (duckduckgo-mcp-server: the README documents `uvx duckduckgo-mcp-server`,
 *    but the Python parser used to win with a broken pip-based setup.)
 *
 * 2) The Python fallback must never install into the system Python:
 *    `uv pip install ... --system` fails with "Access is denied" (os error 5)
 *    on Windows because writing to the global site-packages needs admin rights.
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseRepositoryConfig } from '@/utils/mcp/configparse';
import { checkFileExists } from '@/utils/mcp/configparse/utils';
import { configFromReadme, isPublishedPackageRunner } from '@/utils/mcp/configparse/readme';
import type { MCPStdioConfig } from '@/shared/types/mcp/mcp';

const README_WITH_CONFIG = `
# DuckDuckGo MCP server

## Quickstart

\`\`\`json
{
    "mcpServers": {
        "ddg-search": {
            "command": "uvx",
            "args": ["duckduckgo-mcp-server"]
        }
    }
}
\`\`\`
`;

const README_PLAIN = '# Some Python server\n\nSee the docs.\n';

const README_WITH_NODE_CONFIG = `
# Gmail MCP server

## Install

\`\`\`sh
npm ci
npm run build
\`\`\`

\`\`\`json
{
  "mcpServers": {
    "gmail": {
      "command": "node",
      "args": ["dist/cli.js"]
    }
  }
}
\`\`\`
`;

const PYPROJECT = `
[project]
name = "duckduckgo-mcp-server"
version = "0.5.0"
`;

let repoPath: string;
beforeEach(async () => { repoPath = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-configparse-')); });
afterEach(() => fs.rm(repoPath, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

const repoFiles = (files: Record<string, string>) =>
  Promise.all(Object.entries(files).map(([name, content]) => fs.writeFile(path.join(repoPath, name), content)));

describe('parseRepositoryConfig: README explicit config wins over language heuristics', () => {
  it('takes only files for files, also when a folder has the name of one', async () => {
    const repository = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-configparse-'));
    try {
      await fs.mkdir(path.join(repository, 'pom.xml'));
      await fs.writeFile(path.join(repository, 'build.gradle'), 'plugins {}');
      expect(await checkFileExists(repository, 'pom.xml', true)).toEqual({ exists: false });
      expect(await checkFileExists(repository, 'gradlew')).toEqual({ exists: false });
      expect(await checkFileExists(repository, 'build.gradle')).toEqual({ exists: true });
      expect(await checkFileExists(repository, 'build.gradle', true)).toEqual({ exists: true, content: 'plugins {}' });
    } finally { await fs.rm(repository, { recursive: true, maxRetries: 10, retryDelay: 100 }); }
  });

  it('preserves the uvx env object and ignores dashboard npm build tools', async () => {
    await repoFiles({
      'README.md': '```json\n' + JSON.stringify({ mcpServers: { 'virtual-computer': {
        command: 'uvx', args: ['mcp-virtual-computer'],
        env: { COMPUTER_ID: 'agent-workstation', NETWORK_ACCESS: 'true', ENDPOINT: 'https://example.com/path' },
      } } }) + '\n```\n\nDevelopment only:\n```sh\nnpm install\nnpm run build\n```',
      'package.json': JSON.stringify({ private: true, scripts: { build: 'esbuild' } }),
      'pyproject.toml': '[project]\nname = "mcp-virtual-computer"',
    });
    const result = await parseRepositoryConfig({ repoPath, repoName: 'mcp-virtual-computer' });
    expect(result.runCommand).toBe('uvx');
    expect(result.args).toEqual(['mcp-virtual-computer']);
    expect(result.config?.env).toEqual({ COMPUTER_ID: 'agent-workstation', NETWORK_ACCESS: 'true', ENDPOINT: 'https://example.com/path' });
    expect(result.installCommand).toBe('');
    expect(result.buildCommand).toBe('');
    expect(result.config?._installCommand).toBe('');
    expect(result.config?._buildCommand).toBe('');
  });

  it('uses the mcpServers block from the README even when pyproject.toml exists', async () => {
    await repoFiles({
      'README.md': README_WITH_CONFIG,
      'pyproject.toml': PYPROJECT
    });

    const result = await parseRepositoryConfig({
      repoPath,
      repoName: 'duckduckgo-mcp-server'
    });

    expect(result.detected).toBe(true);
    expect(result.foundExplicitConfig).toBe(true);
    expect(result.runCommand).toBe('uvx');
    expect(result.args).toEqual(['duckduckgo-mcp-server']);
    expect((result.config as Partial<MCPStdioConfig>)?.command).toBe('uvx');
    // The README documents a package-runner setup; no install step must be forced
    expect(result.installCommand ?? '').not.toContain('--system');
  });

  it('supplements an explicit README config with production-safe npm build metadata', async () => {
    await repoFiles({
      'README.md': README_WITH_NODE_CONFIG,
      'package.json': JSON.stringify({
        scripts: {
          build: 'tsc -p tsconfig.build.json',
          start: 'node dist/cli.js'
        }
      }),
      'tsconfig.json': '{}'
    });

    const result = await parseRepositoryConfig({
      repoPath,
      repoName: 'mcp-gmail-oauth'
    });

    expect(result.detected).toBe(true);
    expect(result.foundExplicitConfig).toBe(true);
    expect(result.runCommand).toBe('node');
    expect(result.installCommand).toBe('npm install --include=dev');
    expect(result.buildCommand).toBe('npm run build');
    expect(result.config?._installCommand).toBe('npm install --include=dev');
    expect(result.config?._buildCommand).toBe('npm run build');
  });

  it('falls back to the Python parser when the README has no explicit config', async () => {
    await repoFiles({
      'README.md': README_PLAIN,
      'pyproject.toml': PYPROJECT
    });

    const result = await parseRepositoryConfig({
      repoPath,
      repoName: 'duckduckgo-mcp-server'
    });

    expect(result.detected).toBe(true);
    expect(result.language).toBe('python');
    // Installs into a project-local .venv, never the system Python
    expect(result.installCommand).toBe('uv sync');
    // Runs inside that .venv via uv
    expect(result.runCommand).toBe('uv');
    expect(result.args).toEqual(['run', 'python', '-m', 'duckduckgo_mcp_server']);
  });

  it('uses uv venv + entry point for requirements.txt-only repositories', async () => {
    await repoFiles({
      'README.md': README_PLAIN,
      'requirements.txt': 'httpx\n',
      'main.py': 'print("hi")\n'
    });

    const result = await parseRepositoryConfig({
      repoPath,
      repoName: 'some-server'
    });

    expect(result.language).toBe('python');
    expect(result.installCommand).toBe('uv venv && uv pip install -r requirements.txt');
    expect(result.installCommand).not.toContain('--system');
    expect(result.runCommand).toBe('uv');
    expect(result.args).toEqual(['run', 'python', 'main.py']);
  });
});

const officialReadme = (app: string) => fs.readFile(path.join(__dirname, 'fixtures', 'readmes', `${app}.md`), 'utf8');
const json = (value: unknown) => `\`\`\`json\n${JSON.stringify(value)}\n\`\`\`\n`;

/** The headings and code blocks of github.com/modelcontextprotocol/servers/tree/main/src on 2026-12-25. */
describe('the official apps', () => {
  it.each([
    ['everything', 'npx', ['-y', '@modelcontextprotocol/server-everything'], undefined],
    ['fetch', 'uvx', ['mcp-server-fetch'], undefined],
    ['filesystem', 'npx', ['-y', '@modelcontextprotocol/server-filesystem', '${env:MY_FOLDER}'], ['MY_FOLDER']],
    ['git', 'uvx', ['mcp-server-git'], undefined],
    ['memory', 'npx', ['-y', '@modelcontextprotocol/server-memory'], undefined],
    ['sequentialthinking', 'npx', ['-y', '@modelcontextprotocol/server-sequential-thinking'], undefined],
    ['time', 'uvx', ['mcp-server-time'], undefined],
  ])('%s starts with a command that works', async (app, command, args, requiredValues) => {
    await repoFiles({ 'README.md': await officialReadme(app), 'package.json': '{"scripts":{"build":"tsc"}}' });
    const { config } = await parseRepositoryConfig({ repoPath, repoName: app });
    expect(config).toMatchObject({ command, args, _installCommand: '', _buildCommand: '' });
    expect(config?.requiredValues).toEqual(requiredValues);
  });
});

describe('what a README says', () => {
  it('a block with only an address says nothing about the command, and words of the text are none', async () => {
    await repoFiles({
      'README.md': `${json({ mcpServers: { memory: { type: 'http', url: 'http://127.0.0.1:3001/mcp' } } })}
Needs node 22 or newer.

\`\`\`
The server is written for node and python.
\`\`\`
`,
      'package.json': '{"scripts":{"build":"tsc"}}',
      'tsconfig.json': '{}',
    });
    const { config, foundExplicitConfig } = await parseRepositoryConfig({ repoPath, repoName: 'memory' });
    expect(foundExplicitConfig).toBeFalsy();
    expect(config).toMatchObject({ command: 'node', args: ['dist/index.js'], _buildCommand: 'npm run build' });
  });

  it('takes a command line only from a block, and only a whole one', () => {
    expect(configFromReadme('```bash\npython main.py\n```\n', 'app')).toMatchObject({ isExplicit: false, config: { command: 'python', args: ['main.py'] } });
    expect(configFromReadme('```bash\nnode\n```\nbuild\ninstall\n', 'app')).toEqual({ isExplicit: false, installCommand: '', buildCommand: '' });
  });

  it('reads a part of a file with remarks, keeps nested values and commas, and sees blocks after other blocks', () => {
    const { config } = configFromReadme(`\`\`\`bash
npm i
\`\`\`
text
\`\`\`jsonc
"mcpServers": {
  // the address stays whole
  "computer": { "command": "uvx", "args": ["mcp-virtual-computer", "a,b"],
    "env": { "URL": "https://example.com/path", "PORT": 3000, "KEY": { "value": "\${global:KEY}", "metadata": { "isSecret": true } }, }, },
},
\`\`\`
`, 'computer');
    expect(config?.args).toEqual(['mcp-virtual-computer', 'a,b']);
    expect(config?.env).toEqual({ URL: 'https://example.com/path', PORT: '3000', KEY: { value: '${global:KEY}', metadata: { isSecret: true } } });
  });

  it('takes the app that was asked for, and no example of a call', () => {
    const two = json({ mcpServers: { first: { command: 'uvx', args: ['first'] }, second: { command: 'uvx', args: ['second'] } } });
    expect(configFromReadme(json({ name: 'run', arguments: { command: 'ls -la' } }) + two, 'second').config?.args).toEqual(['second']);
  });

  it('finds the files of the app in its folder and asks for the values that only show how', () => {
    const { config } = configFromReadme(json({ mcpServers: { mail: {
      command: 'node', args: ['/path/to/mail/dist/cli.js', '--inbox=/Users/username/inbox'],
      env: { MAIL_KEY: '<your key>', MAIL_HOST: 'mail.local' },
    } } }), 'mail');
    expect(config).toMatchObject({
      command: 'node', args: ['dist/cli.js', '--inbox=${env:MY_INBOX}'],
      env: { MAIL_KEY: '', MAIL_HOST: 'mail.local', MY_INBOX: '' }, requiredValues: ['MY_INBOX', 'MAIL_KEY'],
    });
    expect(configFromReadme(json({ mcpServers: { git: { command: 'uvx', args: ['mcp-server-git', '--repository', 'path/to/git/repo'] } } }), 'git').config)
      .toMatchObject({ args: ['mcp-server-git', '--repository', '${env:MY_REPOSITORY}'], requiredValues: ['MY_REPOSITORY'] });
    expect(configFromReadme(json({ mcpServers: { weather: { command: 'uv', args: ['--directory', '/ABSOLUTE/PATH/TO/weather', 'run', 'weather.py'] } } }), 'weather')
      .config?.args).toEqual(['--directory', '.', 'run', 'weather.py']);
  });

  it('knows a published package from the files beside it', () => {
    expect(isPublishedPackageRunner('uvx', ['mcp-virtual-computer'])).toBe(true);
    expect(isPublishedPackageRunner('uvx', ['--from', '.', 'server'])).toBe(false);
    expect(isPublishedPackageRunner('npx', ['./local-server'])).toBe(false);
    expect(isPublishedPackageRunner('node', ['dist/server.js'])).toBe(false);
  });
});
