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
import { parseServerConfig } from '@/utils/mcp/parseServerConfig';
import { MCPStdioConfig } from '@/shared/types/mcp/mcp';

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
afterEach(() => fs.rm(repoPath, { recursive: true, force: true }));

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
    } finally { await fs.rm(repository, { recursive: true }); }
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

describe('parseServerConfig: foundExplicitConfig flag', () => {
  it('is true when an mcpServers block is present', () => {
    const parsed = parseServerConfig(README_WITH_CONFIG, false, 'duckduckgo-mcp-server');
    expect(parsed.foundExplicitConfig).toBe(true);
    const stdioConfig = parsed.config as Partial<MCPStdioConfig>;
    expect(stdioConfig.command).toBe('uvx');
    expect(stdioConfig.args).toEqual(['duckduckgo-mcp-server']);
  });

  it('is false for loose commands scraped from prose', () => {
    const parsed = parseServerConfig('Run the server:\n```bash\npython main.py\n```\n', false);
    expect(parsed.foundExplicitConfig).toBe(false);
  });
});
