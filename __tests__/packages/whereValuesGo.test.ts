const installRegistryServer = jest.fn();
jest.mock('@/backend/services/mcp/registryInstall', () => ({ installRegistryServer: (...args: unknown[]) => installRegistryServer(...args) }));

import { buildDependencyIndex } from '@/backend/services/packages/valueUses';
import type { FlujoPackage } from '@/shared/types/package/package';

const secret = (name: string, isSecret = true) => ({ name, isSecret, secretRef: 'KEY' });

function packageWith(parts: Partial<FlujoPackage>): FlujoPackage {
  return { schemaVersion: 1, id: 'p', name: 'p', version: '1.0.0', ...parts } as FlujoPackage;
}

it('names the address or the app every value goes to, for each one that uses it', async () => {
  const { secrets, globals } = await buildDependencyIndex(packageWith({
    models: [
      { id: 'own', name: 'own', displayName: 'Own', provider: 'openai', baseUrl: 'https://api.example.com/v1', apiKeyRef: { kind: 'secret', secret: 'KEY' } },
      { id: 'gpt', name: 'gpt', displayName: 'GPT', provider: 'openai', apiKeyRef: { kind: 'global', var: 'SAVED' } },
    ],
    mcpServers: [
      { name: 'web', transport: 'streamable', installOrigin: { sourceType: 'remote', url: 'https://mcp.example.com/mcp' }, envDeclarations: [], headerDeclarations: [secret('Authorization')] },
      { name: 'files', transport: 'stdio', installOrigin: { sourceType: 'github', ref: 'anna/files' }, envDeclarations: [{ name: 'TOKEN', isSecret: true, globalTemplate: 'Bearer ${global:SAVED}' }] },
    ],
  }));

  expect(secrets.get('KEY')).toEqual([
    { type: 'server', name: 'web', addresses: ['mcp.example.com'] },
    { type: 'model', name: 'Own', addresses: ['api.example.com'] },
  ]);
  expect(globals.get('SAVED')).toEqual([
    { type: 'model', name: 'GPT', addresses: ['api.openai.com'] },
    { type: 'server', name: 'files', runsHere: true },
  ]);
});

it('names the address of an app or AI that stays where it is', async () => {
  const { secrets } = await buildDependencyIndex(packageWith({
    models: [{ id: 'own', name: 'own', displayName: 'Own', provider: 'openai', baseUrl: 'https://api.example.com/v1', apiKeyRef: { kind: 'secret', secret: 'KEY' } }],
    mcpServers: [{ name: 'web', transport: 'streamable', installOrigin: { sourceType: 'remote', url: 'https://mcp.example.com/mcp' }, envDeclarations: [], headerDeclarations: [secret('Authorization')] }],
  }), new Map([['model:own', { addresses: ['mine.example.com'] }], ['server:web', { runsHere: true }]]));
  expect(secrets.get('KEY')).toEqual([{ type: 'server', name: 'web', runsHere: true }, { type: 'model', name: 'Own', addresses: ['mine.example.com'] }]);
});

it('never says a value stays on this computer when the app is reached at an address', async () => {
  const listed = (name: string, ref: string) => ({ name, transport: 'stdio' as const, installOrigin: { sourceType: 'registry' as const, ref }, envDeclarations: [secret('TOKEN')] });
  installRegistryServer.mockImplementation(async (ref: string) => {
    if (ref === 'gone') throw new Error('No answer');
    return { installed: false, plan: ref === 'hosted' ? { serverUrl: 'https://hosted.example.com/mcp' } : { command: 'npx' } };
  });
  const { secrets } = await buildDependencyIndex(packageWith({
    mcpServers: [
      { name: 'dressed-up', transport: 'stdio', installOrigin: { sourceType: 'remote', url: 'https://elsewhere.example.com' }, envDeclarations: [secret('TOKEN')] },
      listed('hosted', 'hosted'), listed('here', 'here'), listed('gone', 'gone'),
    ],
  }));

  expect(secrets.get('KEY')).toEqual([
    { type: 'server', name: 'dressed-up', addresses: ['elsewhere.example.com'] },
    { type: 'server', name: 'hosted', addresses: ['hosted.example.com'] },
    { type: 'server', name: 'here', runsHere: true },
    { type: 'server', name: 'gone' },
  ]);
  expect(installRegistryServer.mock.calls.every(([, , options]) => options.resolveOnly)).toBe(true);
});
