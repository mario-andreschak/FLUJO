/**
 * Tests for MCP roots resolution (#15, revised by issue 46: the roots capability is
 * always declared and roots/list falls back to the server's own rootPath when the user
 * configured no roots anywhere).
 */

// Resolve a sentinel so we can prove global-variable substitution runs before normalization.
jest.mock('@/backend/utils/resolveGlobalVars', () => ({
  resolveGlobalVars: jest.fn(async (v: unknown) =>
    typeof v === 'string' ? v.replace('${global:PROJ}', '/home/me/proj') : v
  ),
}));

import path from 'path';
import fs from 'node:fs/promises';
import os from 'node:os';
import { pathToFileURL } from 'url';
import {
  DEFAULT_WORKSPACE,
  ensureWorkspaceDirs,
  getWorkspaceDataDir,
  updateWorkspaceRoots,
} from '@/utils/workspace';
import {
  normalizeRootUri,
  resolveServerRoots,
  rootsListIsRestricted,
  serverLimitsEachCall,
  unrestrictedHostRoots,
  _resetNodeRootsForTests,
} from '@/backend/services/mcp/roots';

const cfg = (roots?: unknown, rootPath?: string) =>
  ({ name: 'srv', transport: 'stdio', roots, rootPath }) as any;

beforeEach(() => {
  _resetNodeRootsForTests();
});

describe('normalizeRootUri', () => {
  it('passes through file:// URIs', () => {
    expect(normalizeRootUri('file:///home/me/proj')).toBe('file:///home/me/proj');
  });

  it('converts a filesystem path to a file URI', () => {
    // Compare against Node's own conversion so the test is platform-agnostic.
    expect(normalizeRootUri('/home/me/proj')).toBe(pathToFileURL('/home/me/proj').href);
  });

  it('resolves relative paths against the selected workspace', () => {
    expect(normalizeRootUri('.')).toBe(pathToFileURL(getWorkspaceDataDir()).href);
    expect(normalizeRootUri('mcp-servers/srv')).toBe(
      pathToFileURL(path.join(getWorkspaceDataDir(), 'mcp-servers', 'srv')).href,
    );
  });

  it('rejects blanks and non-file URI schemes', () => {
    expect(normalizeRootUri('')).toBeNull();
    expect(normalizeRootUri('   ')).toBeNull();
    expect(normalizeRootUri('https://example.com')).toBeNull();
  });
});

describe('resolveServerRoots', () => {
  it('resolves global vars, converts to file URIs, and derives names', async () => {
    const roots = await resolveServerRoots(cfg(['${global:PROJ}', 'file:///srv/data', '  ']));
    expect(roots).toEqual([
      { uri: pathToFileURL('/home/me/proj').href, name: 'proj' },
      { uri: 'file:///srv/data', name: 'data' },
    ]);
  });

  it('falls back to the server rootPath when no roots are configured (issue 46)', async () => {
    const roots = await resolveServerRoots(cfg(undefined, '/opt/mcp-servers/srv'));
    expect(roots).toEqual([
      { uri: pathToFileURL('/opt/mcp-servers/srv').href, name: 'srv' },
    ]);
  });

  it('resolves a relative rootPath fallback inside the selected workspace', async () => {
    const roots = await resolveServerRoots(cfg(undefined, 'mcp-servers/srv'));
    expect(roots).toEqual([{
      uri: pathToFileURL(path.join(getWorkspaceDataDir(), 'mcp-servers', 'srv')).href,
      name: 'srv',
    }]);
  });

  it('resolves ${global:VAR} in the rootPath fallback too', async () => {
    const roots = await resolveServerRoots(cfg([], '${global:PROJ}'));
    expect(roots).toEqual([{ uri: pathToFileURL('/home/me/proj').href, name: 'proj' }]);
  });

  it('does NOT fall back when server-level roots exist', async () => {
    const roots = await resolveServerRoots(cfg(['/workspace'], '/opt/mcp-servers/srv'));
    expect(roots).toEqual([{ uri: pathToFileURL('/workspace').href, name: 'workspace' }]);
  });

  it('returns an empty list when neither roots nor a usable rootPath exist', async () => {
    expect(await resolveServerRoots(cfg(undefined))).toEqual([]);
    expect(await resolveServerRoots(cfg(undefined, '   '))).toEqual([]);
  });
});

describe('folder access (#1492)', () => {
  const shippedBash = {
    name: 'bash', transport: 'stdio', command: 'node', args: [],
    source: { type: 'marketplace', id: '@mario.andreschak/mcp-bash' },
  } as any;

  it('answers roots/list with the configured roots only as the setting says', () => {
    const projects = ['/code/app'];
    expect(rootsListIsRestricted('off', false, projects)).toBe(false);
    expect(rootsListIsRestricted('always', false, [])).toBe(true);
    // Other servers cannot tell chats apart: auto limits them once the workspace has a project.
    expect(rootsListIsRestricted('auto', false, projects)).toBe(true);
    expect(rootsListIsRestricted('auto', false, [])).toBe(false);
  });

  it('leaves a server that limits each call unrestricted under auto, because FLUJO limits each project chat call', () => {
    expect(rootsListIsRestricted('auto', true, ['/code/app'])).toBe(false);
    expect(rootsListIsRestricted('always', true, ['/code/app'])).toBe(true);
  });

  it('trusts only a shipped bash or filesystem server that says it limits each call', () => {
    const says = { getServerCapabilities: () => ({ experimental: { 'io.flujo/call-folders': { version: 1 } } }) };
    const silent = { getServerCapabilities: () => ({ tools: {} }) };
    expect(serverLimitsEachCall(shippedBash, says)).toBe(true);
    // An older or hand-edited workspace copy ignores the folders sent with a call.
    expect(serverLimitsEachCall(shippedBash, silent)).toBe(false);
    expect(serverLimitsEachCall(shippedBash)).toBe(false);
    expect(serverLimitsEachCall(cfg(), says)).toBe(false);
  });

  it('advertises at least one absolute host filesystem root when unrestricted', async () => {
    const roots = await unrestrictedHostRoots();
    expect(roots.length).toBeGreaterThan(0);
    expect(roots.every((root) => root.uri.startsWith('file://'))).toBe(true);
  });

  it('inherits workspace folders for every server at runtime', async () => {
    const previous = process.env.FLUJO_DATA_DIR;
    const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-mcp-workspace-roots-'));
    process.env.FLUJO_DATA_DIR = dataRoot;
    try {
      const projectA = path.join(dataRoot, 'projects', 'a');
      const projectB = path.join(dataRoot, 'projects', 'b');
      await ensureWorkspaceDirs(DEFAULT_WORKSPACE);
      await updateWorkspaceRoots(DEFAULT_WORKSPACE, [projectA, projectB]);

      const roots = await resolveServerRoots(cfg(['/server-only']));
      expect(roots.map(root => root.uri)).toEqual([
        pathToFileURL(projectA).href,
        pathToFileURL(projectB).href,
        pathToFileURL('/server-only').href,
      ]);
    } finally {
      if (previous === undefined) delete process.env.FLUJO_DATA_DIR;
      else process.env.FLUJO_DATA_DIR = previous;
      await fs.rm(dataRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });
});
