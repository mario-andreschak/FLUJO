/** The settings move out of `experimental` once, and 3.51 still finds what the person set. */
import { readSavedSettings, settingsToSave } from '@/shared/config/savedSettings';
import { StorageKey } from '@/shared/types/storage';
import { loadItem, loadItemForBackup, saveItem } from '@/utils/storage/backend';
import { runWithWorkspace } from '@/utils/workspace';

const from351 = {
  speech: { enabled: true },
  mcp: { lazyStart: true },
  experimental: {
    enabled: false,
    snapshotsEnabled: true,
    requireMcpAppLaunchClick: true,
    toolDescriptionMaxChars: 800,
    compactionThresholdPercent: 60,
    historyKeepRecentMessages: 8,
  },
};
const now = {
  speech: { enabled: true },
  mcp: { lazyStart: true, requireAppLaunchClick: true },
  context: { toolDescriptionMaxChars: 800, compactionThresholdPercent: 60, historyKeepRecentMessages: 8 },
};

describe('settings saved by 3.51', () => {
  it('are taken over into the groups they belong to, without the switches that no longer exist', () => {
    expect(readSavedSettings(from351)).toEqual(now);
    expect(readSavedSettings(readSavedSettings(from351))).toEqual(now);
  });

  it('stay readable by 3.51 after every save', () => {
    expect(settingsToSave(now)).toEqual({
      ...now,
      experimental: {
        requireMcpAppLaunchClick: true, toolDescriptionMaxChars: 800, compactionThresholdPercent: 60, historyKeepRecentMessages: 8,
      },
    });
  });

  it('follow what the person changes in 3.51 after going back to it', () => {
    const saved = settingsToSave(now);
    const changedIn351 = { ...saved, experimental: { requireMcpAppLaunchClick: false, compactionThresholdPercent: 70 } };
    expect(readSavedSettings(changedIn351)).toEqual({
      speech: { enabled: true },
      mcp: { lazyStart: true, requireAppLaunchClick: false },
      context: { compactionThresholdPercent: 70 },
    });
  });

  it('lose a value the person removes, in both shapes', () => {
    expect(settingsToSave({ ...now, context: {}, mcp: {} })).toEqual({ speech: { enabled: true }, context: {}, mcp: {}, experimental: {} });
  });

  it.each([[null], ['text'], [[]], [{ speech: { enabled: true } }], [{ speech: { enabled: true }, experimental: 'broken' }]])(
    'read anything else without inventing values: %j', (saved) => {
      const read = readSavedSettings(saved);
      expect(read).toEqual(saved && typeof saved === 'object' && !Array.isArray(saved) ? { speech: { enabled: true } } : saved);
    });

  it('go through the settings file that way', async () => {
    await runWithWorkspace('saved-settings-test', async () => {
      await saveItem(StorageKey.SPEECH_SETTINGS, from351);
      expect(await loadItemForBackup(StorageKey.SPEECH_SETTINGS, null))
        .toMatchObject({ ...now, experimental: { requireMcpAppLaunchClick: true, compactionThresholdPercent: 60 } });
      expect(await loadItem(StorageKey.SPEECH_SETTINGS, null)).toEqual(now);
    });
  });
});
