/**
 * Tests for headless registry install (brain / self-improvement track):
 * searchRegistry result mapping and installRegistryServer's resolve → config →
 * save+connect → tools chain, including the needsEnv and already-exists guards.
 */

const registryGetJsonMock = jest.fn();
jest.mock('@/backend/utils/registryClient', () => ({
  REGISTRY_ORIGIN: 'https://registry.test',
  registryGetJson: (...a: unknown[]) => registryGetJsonMock(...a),
}));

const loadServerConfigsMock = jest.fn();
const updateServerConfigMock = jest.fn();
const listServerToolsMock = jest.fn();
jest.mock('@/backend/services/mcp', () => ({
  mcpService: {
    loadServerConfigs: (...a: unknown[]) => loadServerConfigsMock(...a),
    updateServerConfig: (...a: unknown[]) => updateServerConfigMock(...a),
    listServerTools: (...a: unknown[]) => listServerToolsMock(...a),
  },
}));

import { searchRegistry, installRegistryServer, prepareRegistryServerRuntime } from '@/backend/services/mcp/registryInstall';
import type { RegistryServerResult } from '@/utils/mcp/registry';

/** A registry entry with an npm stdio package (installable, no required env). */
const npmEntry = (
  name: string,
  extras: Record<string, unknown> = {}
): RegistryServerResult => ({
  server: {
    name,
    description: `The ${name} server`,
    packages: [
      {
        registryType: 'npm',
        identifier: `@example/${name.split('/').pop()}`,
        version: '1.0.0',
        transport: { type: 'stdio' },
        ...extras,
      },
    ],
  },
});

const keyedEntry = (name: string) =>
  npmEntry(name, {
    environmentVariables: [{ name: 'THE_API_KEY', isRequired: true, isSecret: true }],
  });

beforeEach(() => {
  jest.clearAllMocks();
  loadServerConfigsMock.mockResolvedValue([]);
  updateServerConfigMock.mockResolvedValue({ name: 'whatever' });
  listServerToolsMock.mockResolvedValue({ tools: [{ name: 'sing', description: 'sings a song' }] });
});

describe('searchRegistry', () => {
  it('maps entries to hits with installability + required env', async () => {
    registryGetJsonMock.mockResolvedValue({
      servers: [
        npmEntry('io.github.acme/voice'),
        keyedEntry('io.github.acme/keyed-voice'),
        { server: { name: 'io.github.acme/unsupported-voice', packages: [] } },
      ],
    });
    const hits = await searchRegistry('voice');
    expect(hits).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'io.github.acme/voice', installable: true, requiredEnv: [] }),
      expect.objectContaining({ name: 'io.github.acme/keyed-voice', installable: true, requiredEnv: ['THE_API_KEY'] }),
      expect.objectContaining({ name: 'io.github.acme/unsupported-voice', installable: false }),
    ]));
    expect(hits).toHaveLength(3);
    // The registry matches names only; the query must reach the upstream URL.
    const urls = registryGetJsonMock.mock.calls.map(call => call[0] as URL);
    expect(urls.some(url => url.searchParams.get('search') === 'voice')).toBe(true);
    expect(urls.every(url => url.searchParams.get('version') === 'latest')).toBe(true);
  });
});

describe('installRegistryServer', () => {
  it('requires explicit configuration of a disabled existing record without reconnecting or changing it', async () => {
    registryGetJsonMock.mockResolvedValue({ servers: [npmEntry('io.github.acme/voice')] });
    loadServerConfigsMock.mockResolvedValue([{ name: 'voice', disabled: true, command: 'unrelated-owner-command' }]);
    const result = await installRegistryServer('io.github.acme/voice');
    expect(result).toMatchObject({ installed: false, alreadyExisted: true, needsConfiguration: true, existingServerName: 'voice' });
    expect(updateServerConfigMock).not.toHaveBeenCalled();
    expect(listServerToolsMock).not.toHaveBeenCalled();
  });
  it('prepares a runtime even for an existing server without adopting, saving or connecting it', async () => {
    registryGetJsonMock.mockResolvedValue({ servers: [npmEntry('io.github.acme/voice')] });
    loadServerConfigsMock.mockResolvedValue([{ name: 'custom-voice', rootPath: 'C:\\old-path' }]);
    const result = await prepareRegistryServerRuntime('io.github.acme/voice', undefined, { serverName: 'custom-voice' });
    expect(result.config).toMatchObject({ name: 'custom-voice', command: 'npx', rootPath: 'mcp-servers/custom-voice' });
    expect(result.alreadyExisted).toBeUndefined();
    expect(loadServerConfigsMock).not.toHaveBeenCalled();
    expect(updateServerConfigMock).not.toHaveBeenCalled();
    expect(listServerToolsMock).not.toHaveBeenCalled();
  });

  it('restores an exported remote transport even when a local package is listed first', async () => {
    const entry = npmEntry('io.github.github/github-mcp-server');
    entry.server.remotes = [
      {
        type: 'streamable-http',
        url: 'https://api.githubcopilot.com/mcp/',
        headers: [{ name: 'Authorization', isRequired: true, isSecret: true }],
      },
    ];
    registryGetJsonMock.mockResolvedValue({ servers: [entry] });

    const result = await installRegistryServer(entry.server.name, undefined, {
      preferredTransport: 'streamable',
      headerOverrides: {
        Authorization: { value: 'Bearer ${global:GITHUB_TOKEN}', metadata: { isSecret: true } },
      },
    });

    expect(result.installed).toBe(true);
    const config = updateServerConfigMock.mock.calls[0][1];
    expect(config.transport).toBe('streamable');
    expect(config.serverUrl).toBe('https://api.githubcopilot.com/mcp/');
    expect(config.headers.Authorization).toEqual({
      value: 'Bearer ${global:GITHUB_TOKEN}',
      metadata: { isSecret: true },
    });
  });

  it.each(['oauthAutomaticRegistration', 'oauthDynamicClientRegistration'] as const)('lets %s own Authorization while preserving other required headers and the reviewed name', async registrationOption => {
    const entry = npmEntry('com.paypal.mcp/mcp');
    entry.server.remotes = [{
      type: 'streamable-http',
      url: 'https://mcp.paypal.com/mcp',
      headers: [
        { name: 'Authorization', isRequired: true, isSecret: true },
        { name: 'X-Tenant', isRequired: true },
      ],
    }];
    registryGetJsonMock.mockResolvedValue({ servers: [entry] });

    const result = await installRegistryServer(entry.server.name, undefined, {
      preferredTransport: 'streamable',
      serverName: 'paypal',
      [registrationOption]: true,
      headerOverrides: { 'X-Tenant': 'merchant-1' },
      worksGate: false,
    });

    expect(result.installed).toBe(true);
    expect(result.serverName).toBe('paypal');
    expect(result.plan).toEqual(expect.objectContaining({
      serverName: 'paypal',
      requiredEnvNames: ['X-Tenant'],
    }));
    const config = updateServerConfigMock.mock.calls[0][1];
    expect(config.name).toBe('paypal');
    expect(config.rootPath).toBe('mcp-servers/paypal');
    expect(config.headers).toEqual({ 'X-Tenant': 'merchant-1' });
    expect(config.headers.Authorization).toBeUndefined();
  });

  it('does not silently fall back from an exported remote server to local execution', async () => {
    registryGetJsonMock.mockResolvedValue({ servers: [npmEntry('io.github.acme/voice')] });
    const result = await installRegistryServer('io.github.acme/voice', undefined, {
      preferredTransport: 'streamable',
    });
    expect(result.installed).toBe(false);
    expect(result.error).toContain('Confirm local execution');
    expect(updateServerConfigMock).not.toHaveBeenCalled();
  });

  it('installs an npm package end-to-end: config saved (which connects), tools returned', async () => {
    registryGetJsonMock.mockResolvedValue({ servers: [npmEntry('io.github.acme/voice')] });
    const result = await installRegistryServer('io.github.acme/voice');
    expect(result.installed).toBe(true);
    expect(result.tools).toEqual([{ name: 'sing', description: 'sings a song' }]);
    expect(updateServerConfigMock).toHaveBeenCalledTimes(1);
    const [savedName, config] = updateServerConfigMock.mock.calls[0];
    expect(result.serverName).toBe(savedName);
    expect(config).toEqual(
      expect.objectContaining({
        transport: 'stdio',
        command: 'npx',
        args: expect.arrayContaining(['-y', '@example/voice@1.0.0']),
        rootPath: 'mcp-servers/voice',
        disabled: false,
      })
    );
  });

  it('keeps a requested package-server name and its managed root in sync', async () => {
    registryGetJsonMock.mockResolvedValue({ servers: [npmEntry('io.github.acme/voice')] });
    const result = await installRegistryServer('io.github.acme/voice', undefined, {
      serverName: 'custom-voice',
    });

    expect(result.installed).toBe(true);
    const config = updateServerConfigMock.mock.calls[0][1];
    expect(config.name).toBe('custom-voice');
    expect(config.rootPath).toBe('mcp-servers/custom-voice');
  });

  it('refuses to install when required env is missing, reporting needsEnv', async () => {
    registryGetJsonMock.mockResolvedValue({ servers: [keyedEntry('io.github.acme/keyed-voice')] });
    const result = await installRegistryServer('io.github.acme/keyed-voice');
    expect(result.installed).toBe(false);
    expect(result.needsEnv).toEqual(['THE_API_KEY']);
    expect(updateServerConfigMock).not.toHaveBeenCalled();
  });

  it('installs a keyed server that waits for its key when the caller leaves it open', async () => {
    registryGetJsonMock.mockResolvedValue({ servers: [keyedEntry('io.github.acme/keyed-voice')] });
    const result = await installRegistryServer('io.github.acme/keyed-voice', undefined, { leaveOpen: ['EXTRA'] });
    expect(result).toMatchObject({ installed: true, needsEnv: ['THE_API_KEY', 'EXTRA'] });
    expect(updateServerConfigMock.mock.calls[0][1].requiredValues).toEqual(['THE_API_KEY', 'EXTRA']);
  });

  it('installs a keyed server when the env value is provided', async () => {
    registryGetJsonMock.mockResolvedValue({ servers: [keyedEntry('io.github.acme/keyed-voice')] });
    const result = await installRegistryServer('io.github.acme/keyed-voice', { THE_API_KEY: 'sk-123' });
    expect(result.installed).toBe(true);
    const config = updateServerConfigMock.mock.calls[0][1];
    // Secret shape is preserved so the encrypted env handling applies on save.
    expect(config.env.THE_API_KEY).toEqual({ value: 'sk-123', metadata: { isSecret: true } });
  });

  it('applies portable global templates to existing stdio argument positions', async () => {
    registryGetJsonMock.mockResolvedValue({ servers: [npmEntry('io.github.acme/voice')] });
    const result = await installRegistryServer('io.github.acme/voice', undefined, {
      argTemplates: [{ index: 2, value: '--token=${global:API_TOKEN}' }],
    });

    expect(result.installed).toBe(true);
    const config = updateServerConfigMock.mock.calls[0][1];
    expect(config.args).toEqual(['-y', '@example/voice@1.0.0', '--token=${global:API_TOKEN}']);
  });

  it('resolveOnly returns the resolved plan WITHOUT spawning (no updateServerConfig)', async () => {
    registryGetJsonMock.mockResolvedValue({
      servers: [
        {
          ...keyedEntry('io.github.acme/keyed-voice'),
          _meta: { 'io.modelcontextprotocol.registry/official': { status: 'active' } },
        },
      ],
    });
    const result = await installRegistryServer('io.github.acme/keyed-voice', undefined, { resolveOnly: true });
    expect(result.installed).toBe(false);
    expect(updateServerConfigMock).not.toHaveBeenCalled();
    expect(result.plan).toEqual(
      expect.objectContaining({
        command: 'npx',
        args: expect.arrayContaining(['-y', '@example/keyed-voice@1.0.0']),
        serverName: 'keyed-voice',
        requiredEnvNames: ['THE_API_KEY'],
        verificationStatus: 'active',
      })
    );
    // Resolve-only carries required env NAMES only — never a value.
    expect(JSON.stringify(result.plan)).not.toContain('sk-');
  });

  it('the actual-install path also returns the plan and defaults verification to "unverified"', async () => {
    registryGetJsonMock.mockResolvedValue({ servers: [npmEntry('io.github.acme/voice')] });
    const result = await installRegistryServer('io.github.acme/voice');
    expect(result.installed).toBe(true);
    expect(result.plan?.command).toBe('npx');
    expect(result.plan?.verificationStatus).toBe('unverified');
  });

  it('still surfaces the plan alongside needsEnv when required env is missing', async () => {
    registryGetJsonMock.mockResolvedValue({ servers: [keyedEntry('io.github.acme/keyed-voice')] });
    const result = await installRegistryServer('io.github.acme/keyed-voice');
    expect(result.installed).toBe(false);
    expect(result.needsEnv).toEqual(['THE_API_KEY']);
    expect(result.plan?.requiredEnvNames).toEqual(['THE_API_KEY']);
    expect(updateServerConfigMock).not.toHaveBeenCalled();
  });

  it('never clobbers an existing server — reuses it and reports alreadyExisted', async () => {
    registryGetJsonMock.mockResolvedValue({ servers: [npmEntry('io.github.acme/voice')] });
    loadServerConfigsMock.mockResolvedValue([{ name: 'voice' }]);
    const result = await installRegistryServer('io.github.acme/voice');
    expect(result.installed).toBe(true);
    expect(result.alreadyExisted).toBe(true);
    expect(updateServerConfigMock).not.toHaveBeenCalled();
    expect(listServerToolsMock).toHaveBeenCalledWith('voice');
  });

  it.each([
    { name: 'voice', transport: 'stdio', command: 'another-command', args: [] },
    { name: 'voice', disabled: false },
    { name: 'voice', transport: 'stdio', command: 'npx', args: ['-y', '@example/voice@9.0.0'] },
    { name: 'voice', transport: 'stdio', command: 'npx', args: ['-y', '@example/voice@1.0.0'], source: { type: 'registry', registryName: 'io.unrelated/voice' } },
  ])('never adopts a mismatched or incomplete existing record under a reviewed exact plan: %j', async existing => {
    registryGetJsonMock.mockResolvedValue({ servers: [npmEntry('io.github.acme/voice')] });
    const prepared = await prepareRegistryServerRuntime('io.github.acme/voice');
    loadServerConfigsMock.mockResolvedValue([existing]);
    const result = await installRegistryServer('io.github.acme/voice', undefined, { expectedPlan: prepared.plan });
    expect(result).toMatchObject({ installed: false, alreadyExisted: true, needsConfiguration: true, existingServerName: 'voice' });
    expect(result.error).toContain('reviewed Registry plan');
    expect(listServerToolsMock).not.toHaveBeenCalled();
    expect(updateServerConfigMock).not.toHaveBeenCalled();
  });

  it('reuses an existing exact runtime and source under its reviewed plan without writing configuration', async () => {
    registryGetJsonMock.mockResolvedValue({ servers: [npmEntry('io.github.acme/voice')] });
    const prepared = await prepareRegistryServerRuntime('io.github.acme/voice');
    loadServerConfigsMock.mockResolvedValue([{ ...prepared.config, disabled: false }]);
    const result = await installRegistryServer('io.github.acme/voice', undefined, { expectedPlan: prepared.plan });
    expect(result).toMatchObject({ installed: true, alreadyExisted: true, serverName: 'voice' });
    expect(listServerToolsMock).toHaveBeenCalledTimes(1);
    expect(listServerToolsMock).toHaveBeenCalledWith('voice');
    expect(updateServerConfigMock).not.toHaveBeenCalled();
  });

  it('refuses an existing different remote endpoint under a reviewed remote plan', async () => {
    registryGetJsonMock.mockResolvedValue({ servers: [{ server: { name: 'io.github.acme/remote-voice', remotes: [{ type: 'streamable-http', url: 'https://voice.example.test/mcp' }] } }] });
    const prepared = await prepareRegistryServerRuntime('io.github.acme/remote-voice');
    loadServerConfigsMock.mockResolvedValue([{ ...prepared.config, serverUrl: 'https://unrelated.example.test/mcp' }]);
    const result = await installRegistryServer('io.github.acme/remote-voice', undefined, { expectedPlan: prepared.plan });
    expect(result).toMatchObject({ installed: false, needsConfiguration: true, existingServerName: prepared.serverName });
    expect(listServerToolsMock).not.toHaveBeenCalled();
    expect(updateServerConfigMock).not.toHaveBeenCalled();
  });

  it('errors cleanly on unknown entries, unsupported entries, and registry failures', async () => {
    registryGetJsonMock.mockResolvedValue({ servers: [] });
    expect((await installRegistryServer('ghost/none')).installed).toBe(false);

    registryGetJsonMock.mockResolvedValue({ servers: [{ server: { name: 'x/unsupported', packages: [] } }] });
    const unsupported = await installRegistryServer('x/unsupported');
    expect(unsupported.installed).toBe(false);
    expect(unsupported.error).toContain('no install method');

    registryGetJsonMock.mockRejectedValue(new Error('registry down'));
    const failed = await installRegistryServer('x/y');
    expect(failed.installed).toBe(false);
    expect(failed.error).toContain('registry down');
  });

  it('never substitutes the first fuzzy result for a requested exact name', async () => {
    registryGetJsonMock.mockResolvedValue({ servers: [npmEntry('ai.example/similar')] });
    const result = await installRegistryServer('ai.example/exact');
    expect(result).toEqual(expect.objectContaining({
      installed: false,
      error: 'No registry entry found for "ai.example/exact"',
    }));
    expect(updateServerConfigMock).not.toHaveBeenCalled();
  });
});
