/**
 * The three-way "Folder access" choice (#1492) and how a setting saved by the
 * old on/off switch carries over.
 */
import { mcpFolderAccessOf, withMigratedFolderAccess } from '@/shared/config/mcpFolderAccess';
import { withoutRetiredSettings } from '@/shared/config/retiredSettings';

describe('folder access setting', () => {
  it('defaults to auto when nothing was ever saved', () => {
    expect(mcpFolderAccessOf(undefined)).toBe('auto');
    expect(mcpFolderAccessOf({ speech: { enabled: false } })).toBe('auto');
    expect(mcpFolderAccessOf({ mcp: { folderAccess: 'sometimes' } })).toBe('auto');
  });

  it('carries the old switch over: on becomes always, switched back off stays off', () => {
    expect(mcpFolderAccessOf({ experimental: { restrictMcpFilesystemToRoots: true } })).toBe('always');
    expect(mcpFolderAccessOf({ experimental: { restrictMcpFilesystemToRoots: false } })).toBe('off');
  });

  it('prefers the new choice over the old switch', () => {
    expect(mcpFolderAccessOf({
      mcp: { folderAccess: 'auto' },
      experimental: { restrictMcpFilesystemToRoots: true },
    })).toBe('auto');
  });

  it('moves the old switch into mcp.folderAccess when settings are read or saved', () => {
    const saved = {
      speech: { enabled: true },
      mcp: { lazyStart: true },
      experimental: { restrictMcpFilesystemToRoots: true, requireMcpAppLaunchClick: true },
    };
    expect(withoutRetiredSettings(saved)).toEqual({
      speech: { enabled: true },
      mcp: { lazyStart: true, folderAccess: 'always' },
      experimental: { requireMcpAppLaunchClick: true },
    });
    expect(withMigratedFolderAccess({ experimental: { restrictMcpFilesystemToRoots: false } }))
      .toEqual({ experimental: {}, mcp: { folderAccess: 'off' } });
  });

  it('leaves settings without the old switch untouched', () => {
    const settings = { speech: { enabled: true }, experimental: {} };
    expect(withMigratedFolderAccess(settings)).toBe(settings);
    expect(mcpFolderAccessOf(withoutRetiredSettings(settings))).toBe('auto');
  });
});
