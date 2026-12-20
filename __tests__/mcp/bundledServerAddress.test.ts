import { bundledServerAddress } from '@/backend/services/mcp/bundledServerAddress';
import { resolveStdioLaunch } from '@/backend/services/mcp/connection';
import { createShippedServerConfig, SHIPPED_MCP_SERVERS } from '@/backend/services/mcp/shippedServers';
import type { MCPStdioConfig } from '@/shared/types/mcp';

const HERE = 'http://127.0.0.1:4300';

describe('the address a bundled server gets', () => {
  it.each([undefined, '', '  ', 'http://127.0.0.1:4200', 'http://localhost:4200/', 'http://[::1]:4200', HERE])(
    'is where FLUJO runs now when its record says %p',
    (saved) => {
      expect(bundledServerAddress(saved, { FLUJO_BASE_URL: HERE })).toBe(HERE);
    },
  );

  it.each([
    'https://flujo.example.com', 'http://192.168.1.20:4200', 'http://host.docker.internal:4200',
    'http://127.0.0.1:8080/flujo', 'http://user:pass@127.0.0.1:4200', '${global:OTHER_FLUJO}',
  ])('stays %s when a person chose that', (saved) => {
    expect(bundledServerAddress(saved, { FLUJO_BASE_URL: HERE, PORT: '4300' })).toBe(saved);
  });

  it('stays on this computer, on the port FLUJO listens on, when FLUJO itself is announced at a public address', () => {
    expect(bundledServerAddress('http://127.0.0.1:4200', { FLUJO_BASE_URL: 'https://flujo.example.com', PORT: '4300' })).toBe(HERE);
    expect(bundledServerAddress('http://127.0.0.1:4200', { FLUJO_BASE_URL: 'https://flujo.example.com' })).toBe('http://127.0.0.1:4200');
    expect(bundledServerAddress(undefined, { FLUJO_BASE_URL: 'https://flujo.example.com', PORT: '4300' })).toBe('https://flujo.example.com');
  });

  it('is unknown only when neither FLUJO nor the record names one', () => {
    expect(bundledServerAddress(undefined, {})).toBeUndefined();
    expect(bundledServerAddress('http://127.0.0.1:4200', {})).toBe('http://127.0.0.1:4200');
  });
});

describe('launching a server after FLUJO moved to another port', () => {
  const names = ['FLUJO_BASE_URL', 'FLUJO_EXPOSURE_MODE', 'FLUJO_OWNER_AUTH_FILE', 'FLUJO_MCP_TRUSTED_HOST_FILE',
    'FLUJO_MCP_ISOLATION_FILE', 'FLUJO_WORKER_MODE', 'FLUJO_EXTRA_LOCAL_HOSTS', 'FLUJO_MCP_APP_HOST_ORIGINS',
    'FLUJO_MCP_APP_SANDBOX_PUBLIC_URL'];
  const previous = Object.fromEntries(names.map(name => [name, process.env[name]]));
  beforeEach(() => {
    for (const name of names) delete process.env[name];
    process.env.FLUJO_EXPOSURE_MODE = 'localhost';
    process.env.FLUJO_BASE_URL = HERE;
  });
  afterAll(() => {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  });

  const launchedAt = async (config: MCPStdioConfig, saved?: string) => (await resolveStdioLaunch({
    ...config, env: { ...config.env, ...(saved === undefined ? {} : { FLUJO_BASE_URL: saved }) },
  })).env.FLUJO_BASE_URL;

  it.each(SHIPPED_MCP_SERVERS.map(item => item.defaultName))('gives the bundled %s server the current address', async (name) => {
    const config = createShippedServerConfig(SHIPPED_MCP_SERVERS.find(item => item.defaultName === name)!);
    expect(config.env).not.toHaveProperty('FLUJO_BASE_URL');
    await expect(launchedAt(config)).resolves.toBe(HERE);
    await expect(launchedAt(config, 'http://127.0.0.1:4200')).resolves.toBe(HERE);
  });

  it('keeps an address a person chose for the flujo server, and never touches other servers', async () => {
    const flujo = createShippedServerConfig(SHIPPED_MCP_SERVERS.find(item => item.defaultName === 'flujo')!);
    await expect(launchedAt(flujo, 'https://other-flujo.example.com')).resolves.toBe('https://other-flujo.example.com');
    const other: MCPStdioConfig = { ...flujo, name: 'mine', source: { type: 'local' } };
    await expect(launchedAt(other, 'http://127.0.0.1:4200')).resolves.toBe('http://127.0.0.1:4200');
    await expect(launchedAt(other)).resolves.toBeUndefined();
  });

  it('gives it the current data folders too, whatever its record says', async () => {
    const flujo = createShippedServerConfig(SHIPPED_MCP_SERVERS.find(item => item.defaultName === 'flujo')!);
    const moved = await resolveStdioLaunch({ ...flujo, env: { ...flujo.env,
      FLUJO_PARENT_DATA_DIR: '/old', FLUJO_DATA_DIR: '/old/workspaces/renamed', FLUJO_WORKSPACE: 'renamed' } });
    expect(moved.env).toMatchObject({ FLUJO_PARENT_DATA_DIR: flujo.env.FLUJO_PARENT_DATA_DIR,
      FLUJO_DATA_DIR: flujo.env.FLUJO_DATA_DIR, FLUJO_WORKSPACE: flujo.env.FLUJO_WORKSPACE });
  });
});
