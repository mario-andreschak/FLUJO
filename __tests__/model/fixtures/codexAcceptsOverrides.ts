import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const { spawnSync } = jest.requireActual<typeof import('node:child_process')>('node:child_process');
const { bundledCodexExecutable } = jest.requireActual<typeof import('@/backend/services/model/adapters/codexRestrictedProfile')>(
  '@/backend/services/model/adapters/codexRestrictedProfile');

/** The `--config` values the Codex SDK makes of a nested configuration. */
export function codexConfigArguments(config: object, prefix = ''): string[] {
  return Object.entries(config).flatMap(([key, value]) => value && typeof value === 'object' && !Array.isArray(value)
    ? codexConfigArguments(value, `${prefix}${key}.`)
    : ['-c', `${prefix}${key}=${JSON.stringify(value)}`]);
}

/**
 * Starts the bundled Codex itself with these overrides. It needs no sign-in and
 * ends at once, because its input is closed. A model catalogue named in the
 * overrides is replaced by the one Codex carries, so the file exists.
 */
export function expectCodexAcceptsOverrides(args: readonly string[]): void {
  const home = mkdtempSync(path.join(os.tmpdir(), 'flujo-codex-overrides-'));
  const codex = (...values: string[]) => spawnSync(bundledCodexExecutable(), values, { cwd: home, input: '', encoding: 'utf8',
    env: { ...process.env, CODEX_HOME: home, HOME: home, USERPROFILE: home }, windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
  try {
    writeFileSync(path.join(home, 'config.toml'), '[features]\nplugins = false\n');
    const catalog = path.join(home, 'models.json');
    const overrides = args.flatMap((arg, index) => {
      if (arg !== '-c' && arg !== '--config') return [];
      const override = args[index + 1];
      return ['-c', override.startsWith('model_catalog_json=') ? `model_catalog_json=${JSON.stringify(catalog)}` : override];
    });
    expect(overrides).not.toHaveLength(0);
    writeFileSync(catalog, codex('debug', 'models', '--bundled').stdout);
    const { status, stderr } = codex(...overrides, 'app-server');
    expect({ status, refusal: /^Error: .*/m.exec(stderr)?.[0] }).toEqual({ status: 0, refusal: undefined });
  } finally {
    rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}
