const bundled = jest.fn();
const version = jest.fn();
jest.mock('@/backend/services/model/adapters/codexRestrictedProfile', () => ({ bundledCodexExecutable: () => bundled() }));
jest.mock('@/backend/services/model/adapters/codexRuntimeUpdate', () => ({ readOrdinaryCodexVersion: (path: string) => version(path) }));
const inTerminal = jest.fn();
jest.mock('@/backend/services/fleet/programCheck', () => ({ findInTerminal: (name: string) => inTerminal(name) }));
import { codexLoginCommand, inspectBundledCodexSetup } from '@/backend/services/model/adapters/codexSetup';

beforeEach(() => inTerminal.mockReset().mockResolvedValue(null));

it('uses the executable already shipped with FLUJO', async () => {
  bundled.mockReturnValue('C:\\Program Files\\FLUJO\\codex.exe');
  version.mockResolvedValue('0.162.1');
  expect(await inspectBundledCodexSetup()).toEqual({ bundled: true,
    loginCommand: codexLoginCommand('C:\\Program Files\\FLUJO\\codex.exe') });
  expect(version).toHaveBeenCalledWith('C:\\Program Files\\FLUJO\\codex.exe');
});
it('names the short command where the person has installed Codex', async () => {
  bundled.mockReturnValue('/flujo/codex');
  version.mockResolvedValue('0.180.0');
  inTerminal.mockResolvedValue('/usr/local/bin/codex');
  expect(await inspectBundledCodexSetup()).toEqual({ bundled: true, loginCommand: 'codex login' });
});
it('offers installation only when the bundled executable cannot run', async () => {
  version.mockRejectedValue(new Error('missing executable'));
  expect(await inspectBundledCodexSetup()).toEqual({ bundled: false });
});
it('quotes literal Windows and POSIX paths', () => {
  expect(codexLoginCommand("C:\\Mo'e $home\\codex.exe", 'win32')).toBe("& 'C:\\Mo''e $home\\codex.exe' login");
  expect(codexLoginCommand("/a'b/codex", 'linux')).toBe("'/a'\\''b/codex' login");
});
