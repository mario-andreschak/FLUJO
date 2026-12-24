/**
 * Registry packages that run on this computer and answer over HTTP (#392). The entries below are shaped like real
 * ones: publishers write their address with their own argument and variable names, with a fixed port, or point it at
 * a hosted server.
 */
import { buildConfigFromOption, getInstallOptions, startedByFlujo, type RegistryKeyValueInput, type RegistryPackage, type RegistryRemote } from '@/utils/mcp/registry';
import type { MCPServerConfig, MCPStdioConfig } from '@/shared/types/mcp';
import { missingRequiredValues, withMcpValues } from '@/utils/mcp/values';

const entry = (pkg: RegistryPackage, remotes: RegistryRemote[] = []) => ({ name: 'io.github.example/weather', packages: [pkg], remotes });
const built = (pkg: RegistryPackage) => {
  const server = entry(pkg);
  const [option] = getInstallOptions(server);
  return buildConfigFromOption(server, option) as MCPStdioConfig;
};
const http = (url: string, headers?: RegistryKeyValueInput[]) =>
  ({ type: 'streamable-http', url, ...(headers ? { headers } : {}) });

describe('a registry package that answers over HTTP', () => {
  it('gets a free port through the argument its address names', () => {
    const config = built({ registryType: 'npm', identifier: '@example/weather', transport: http('http://localhost:{--port}/mcp'),
      packageArguments: [{ type: 'positional', value: 'serve' }, { type: 'named', name: '--port', value: '8787' }] });
    expect(config).toMatchObject({ transport: 'stdio', command: 'npx', args: ['-y', '@example/weather', 'serve', '--port', '${port}'],
      http: { url: 'http://localhost:${port}/mcp', type: 'streamable' } });
  });

  it('gets a free port through the variable its address names, so the port stays editable in one place', () => {
    const config = built({ registryType: 'pypi', identifier: 'weather', transport: { type: 'sse', url: 'http://127.0.0.1:{WEATHER_PORT}/sse' },
      environmentVariables: [{ name: 'WEATHER_PORT', default: '8080' }] });
    expect(config.env).toEqual({ WEATHER_PORT: '${port}' });
    expect(config.http).toEqual({ url: 'http://127.0.0.1:${env:WEATHER_PORT}/sse', type: 'sse' });
  });

  it('finds the port setting when the address repeats its number, and keeps a port nobody can change', () => {
    const pkg = { registryType: 'npm', identifier: 'weather', transport: http('http://localhost:9000/mcp') };
    expect(built({ ...pkg, environmentVariables: [{ name: 'PORT', default: '9000' }] }).env).toEqual({ PORT: '${port}' });
    expect(built(pkg).http?.url).toBe('http://localhost:9000/mcp');
  });

  it('publishes a container only on this computer, on a free port', () => {
    const image = { registryType: 'oci', identifier: 'example/weather:1' };
    expect(built({ ...image, transport: http('http://localhost:9998/mcp'), runtimeArguments: [{ type: 'named', name: '-p', value: '9998:8000' }] }).args)
      .toEqual(['run', '-i', '--rm', '-p', '127.0.0.1:${port}:8000', 'example/weather:1']);
    expect(built({ ...image, transport: http('http://localhost:8484/mcp') })).toMatchObject({
      args: ['run', '-i', '--rm', '-p', '127.0.0.1:${port}:8484', 'example/weather:1'], http: { url: 'http://localhost:${port}/mcp' } });
    const bound = built({ ...image, transport: http('http://{HOST}:{PORT}/mcp'),
      environmentVariables: [{ name: 'HOST', default: '127.0.0.1' }, { name: 'PORT', default: '9001' }] });
    expect(bound).toMatchObject({ env: { HOST: '0.0.0.0', PORT: '9001' }, http: { url: 'http://127.0.0.1:${port}/mcp' },
      args: ['run', '-i', '--rm', '-p', '127.0.0.1:${port}:${env:PORT}', '-e', 'HOST', '-e', 'PORT', 'example/weather:1'] });
  });

  it('leaves the ports of a container on the network of this computer alone', () => {
    const config = built({ registryType: 'oci', identifier: 'example/weather', transport: http('http://localhost:9001/mcp'),
      runtimeArguments: [{ type: 'named', name: '--network', value: 'host' }] });
    expect(config.args).toEqual(['run', '-i', '--rm', '--network', 'host', 'example/weather']);
    expect(config.http?.url).toBe('http://localhost:9001/mcp');
  });

  it('asks for keys and parts of the address the package leaves open', () => {
    const config = built({ registryType: 'npm', identifier: 'weather', transport: http('http://localhost:3577/hives/{HIVE_ID}/mcp',
      [{ name: 'Authorization', value: 'Bearer {render_key}' }, { name: 'X-Team' }]),
      environmentVariables: [{ name: 'HIVE_ID' }] });
    expect(config.http).toEqual({ url: 'http://localhost:3577/hives/${env:HIVE_ID}/mcp', type: 'streamable',
      headers: { Authorization: 'Bearer ${env:RENDER_KEY}', 'X-Team': '${env:HEADER_X_TEAM}' } });
    expect(config.env.RENDER_KEY).toEqual({ value: '', metadata: { isSecret: true } });
    expect(missingRequiredValues(config)).toEqual(['HIVE_ID', 'RENDER_KEY']);
    expect(missingRequiredValues({ ...config, env: { HIVE_ID: 'h', RENDER_KEY: 'k' } })).toEqual([]);
    const { HIVE_ID: _removed, ...rest } = config.env;
    expect(missingRequiredValues(withMcpValues(config, { env: rest }))).toEqual(['RENDER_KEY']);
  });

  it('treats an address on the internet as the hosted server it is, once', () => {
    const pkg = { registryType: 'npm', identifier: 'weather', transport: http('https://mcp.example.com/mcp') };
    const hosted = { type: 'streamable-http', url: 'https://mcp.example.com/mcp' };
    expect(getInstallOptions(entry(pkg))).toMatchObject([{ kind: 'remote', remote: hosted }]);
    expect(getInstallOptions(entry(pkg, [hosted]))).toHaveLength(1);
    expect(getInstallOptions(entry({ ...pkg, transport: http('http://192.168.1.10:80/mcp') }))).toMatchObject([{ kind: 'remote' }]);
  });

  it.each([undefined, 'not a url', 'ftp://localhost:1/mcp', 'http://{--host}/mcp', 'https://{TENANT}.example.com/mcp', 'http://localhost:{--port}/mcp'])(
    'leaves out a package without a usable address (%s)', url => {
      expect(getInstallOptions(entry({ registryType: 'npm', identifier: 'weather', transport: { type: 'streamable-http', url } }))).toEqual([]);
    });

  it('comes after the choices that need no local port', () => {
    const server = { name: 'io.github.example/weather', packages: [
      { registryType: 'npm', identifier: 'over-http', transport: http('http://127.0.0.1:9000/mcp') },
      { registryType: 'npm', identifier: 'plain', transport: { type: 'stdio' } },
    ], remotes: [{ type: 'sse', url: 'https://mcp.example.com/sse' }] };
    expect(getInstallOptions(server).map(({ label }) => label)).toEqual(['npm: plain', 'Remote (SSE): https://mcp.example.com/sse', 'npm: over-http']);
  });
});

describe('an app whose program was started by hand', () => {
  const byHand = { name: 'weather', transport: 'streamable', serverUrl: 'http://localhost:8088/mcp', headers: {}, disabled: false, rootPath: '',
    env: { PORT: '8088' }, _buildCommand: '', _installCommand: '', launch: { command: 'docker', args: ['run', '-i', 'example/weather'] } } as MCPServerConfig;

  it('is started by FLUJO at the same address', () => {
    expect(startedByFlujo(byHand)).toEqual({ name: 'weather', transport: 'stdio', command: 'docker', disabled: false, rootPath: '',
      args: ['run', '-p', '127.0.0.1:8088:8088', '-i', 'example/weather'], http: { url: 'http://localhost:8088/mcp', type: 'streamable' },
      env: { PORT: '8088' }, _buildCommand: '', _installCommand: '' });
  });

  it('stays as it is when the address is on another computer, or a header would have to move', () => {
    expect(startedByFlujo({ ...byHand, serverUrl: 'https://mcp.example.com/mcp' } as MCPServerConfig)).toBeNull();
    expect(startedByFlujo({ ...byHand, headers: { Authorization: 'x' } } as MCPServerConfig)).toBeNull();
  });
});
