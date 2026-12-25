import { promises as fs } from 'node:fs';
import path from 'node:path';
import { mayFallAsleep, programsThatKeepAwake } from '@/backend/services/stayAwake/computer';

let mockBattery = "Now drawing from 'AC Power'";
jest.mock('node:child_process', () => ({
  ...jest.requireActual('node:child_process'),
  execFile: (_file: string, _args: string[], _options: object, done: (error: null, out: { stdout: string }) => void) => done(null, { stdout: mockBattery }),
}));

afterEach(() => jest.restoreAllMocks());

const commands = async (onlyPluggedIn: boolean, platform: NodeJS.Platform) =>
  (await programsThatKeepAwake({ onlyPluggedIn }, platform, 4711)).map(({ command }) => path.posix.basename(command.replace(/\\/g, '/')));

function laptop(supplies: Record<string, Record<string, string>>): void {
  jest.spyOn(fs, 'readdir').mockResolvedValue(Object.keys(supplies) as never);
  jest.spyOn(fs, 'readFile').mockImplementation(async (file) => {
    const [name, fact] = String(file).split(/[\\/]/).slice(-2);
    const value = supplies[name][fact];
    if (value === undefined) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
    return `${value}\n`;
  });
}

it.each(['win32', 'darwin', 'linux'] as const)('starts only programs that end with FLUJO on %s', async (platform) => {
  const programs = await programsThatKeepAwake({ onlyPluggedIn: false }, platform, 4711);
  expect(programs.length).toBeGreaterThan(0);
  for (const { args } of programs) expect(args.join(' ')).toMatch(/4711/);
});

it('asks Windows for the system and never for the screen, and looks at the battery only when that counts', async () => {
  const script = async (onlyPluggedIn: boolean) => (await programsThatKeepAwake({ onlyPluggedIn }, 'win32', 4711))[0].args.at(-1)!;
  expect(await script(true)).toMatch(/\$systemRequired = 1\n[\s\S]*-not \(\$true -and \$onBattery\)/);
  expect(await script(false)).toContain('-not ($false -and $onBattery)');
});

it('lets a Mac on battery sleep unless it is to stay awake always', async () => {
  mockBattery = "Now drawing from 'Battery Power'";
  expect(await commands(true, 'darwin')).toEqual([]);
  expect(await commands(false, 'darwin')).toEqual(['caffeinate']);
  mockBattery = "Now drawing from 'AC Power'";
  expect(await commands(true, 'darwin')).toEqual(['caffeinate']);
});

it('lets a Linux laptop on battery sleep unless it is to stay awake always', async () => {
  laptop({ AC: { type: 'Mains', online: '0' }, BAT0: { type: 'Battery', status: 'Discharging' } });
  expect(await commands(true, 'linux')).toEqual([]);
  expect(await commands(false, 'linux')).toHaveLength(3);
});

it.each([
  ['is plugged in', { AC: { type: 'Mains', online: '1' }, BAT0: { type: 'Battery', status: 'Discharging' } }],
  ['has only a mouse with a battery', { hid: { type: 'Battery', status: 'Discharging', scope: 'Device' } }],
  ['has no battery', {}],
])('stays awake when a Linux computer %s', async (_what, supplies) => {
  laptop(supplies);
  expect(await commands(true, 'linux')).toHaveLength(3);
});

it('counts as plugged in when Linux tells nothing about its power', async () => {
  jest.spyOn(fs, 'readdir').mockRejectedValue(new Error('missing'));
  expect(await commands(true, 'linux')).toHaveLength(3);
});

it('leaves servers, containers and cloud machines alone', () => {
  expect(mayFallAsleep('win32', {} as NodeJS.ProcessEnv)).toBe(true);
  expect(mayFallAsleep('darwin', {} as NodeJS.ProcessEnv)).toBe(true);
  expect(mayFallAsleep('linux', { WAYLAND_DISPLAY: 'wayland-0' } as unknown as NodeJS.ProcessEnv)).toBe(true);
  expect(mayFallAsleep('linux', {} as NodeJS.ProcessEnv)).toBe(false);
  expect(mayFallAsleep('linux', { DISPLAY: ':0', FLUJO_FLEET_KIND: 'docker' } as unknown as NodeJS.ProcessEnv)).toBe(false);
});
