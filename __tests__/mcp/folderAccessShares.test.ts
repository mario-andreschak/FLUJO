/**
 * Folder access "Off" must never be narrower than "Auto" (#1492 review): on
 * Windows "the whole computer" is a list of drive letters, and a project on a
 * network share or in WSL lies on none of them.
 */
jest.mock('@/backend/utils/resolveGlobalVars', () => ({ resolveGlobalVars: jest.fn(async (value: unknown) => value) }));

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MCP_CALL_FOLDERS_CAPABILITY } from '@/shared/config/mcpFolderAccess';
import { rootsListFor, shareRootOf, _resetNodeRootsForTests } from '@/backend/services/mcp/roots';
import { CALL_FOLDERS_CAPABILITY, runWithCallFolders, workingBaseDir } from '../../mcp-servers/shared/src/index';
import type { MCPServerConfig } from '@/shared/types/mcp';

const bash = {
  name: 'bash', transport: 'stdio', command: 'node', args: [], env: {},
  internalPackage: '@mario.andreschak/mcp-bash',
} as unknown as MCPServerConfig;

const onWindows = process.platform === 'win32' ? it : it.skip;
const wslProject = '\\\\wsl.localhost\\Ubuntu\\home\\me\\app';
const shareProject = '\\\\server\\share\\repo';

beforeEach(() => _resetNodeRootsForTests());

it('names the same capability in FLUJO and in its tool servers', () => {
  expect(CALL_FOLDERS_CAPABILITY).toBe(MCP_CALL_FOLDERS_CAPABILITY);
});

it('finds the share of a Windows folder that is on no drive letter', () => {
  expect(shareRootOf(wslProject, 'win32')).toBe('\\\\wsl.localhost\\Ubuntu\\');
  expect(shareRootOf(shareProject, 'win32')).toBe('\\\\server\\share\\');
  expect(shareRootOf('C:\\code\\app', 'win32')).toBeUndefined();
  expect(shareRootOf('\\\\?\\C:\\code\\app', 'win32')).toBeUndefined();
  expect(shareRootOf('/home/me/app', 'linux')).toBeUndefined();
});

onWindows('gives FLUJO\'s own tools the share of a network or WSL project under "Off" and "Auto"', async () => {
  for (const access of ['off', 'auto'] as const) {
    const roots = (await rootsListFor(access, bash, [wslProject, shareProject], true)).map(root => fileURLToPath(root.uri));
    expect(roots).toEqual(expect.arrayContaining(['\\\\wsl.localhost\\Ubuntu\\', '\\\\server\\share\\']));
    expect(roots.some(root => /^[A-Z]:\\$/i.test(root))).toBe(true);
  }
});

onWindows('starts a bash call without cwd in a network share project under "Off"', async () => {
  const roots = (await rootsListFor('off', bash, [shareProject], true)).map(root => fileURLToPath(root.uri));
  const base = runWithCallFolders({ projectDir: shareProject }, () => workingBaseDir(roots, path.join('C:\\', 'flujo-data')));
  expect(base).toBe(shareProject);
});
