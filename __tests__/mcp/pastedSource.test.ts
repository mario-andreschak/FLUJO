import { readPastedSource } from '@/utils/mcp/pastedSource';

describe('readPastedSource', () => {
  it.each([
    ['https://github.com/owner/repo', 'https://github.com/owner/repo'],
    ['github.com/owner/repo', 'https://github.com/owner/repo'],
    ['github:https://github.com/owner/repo', 'https://github.com/owner/repo'],
    ['git@github.com:owner/repo.git', 'https://github.com/owner/repo.git'],
  ])('takes %s as a GitHub link', (text, repositoryUrl) => {
    expect(readPastedSource(text)).toEqual({ kind: 'github', repositoryUrl });
  });

  it.each([
    ['https://mcp.linear.app/mcp', 'https://mcp.linear.app/mcp'],
    ['mcp.linear.app/mcp', 'https://mcp.linear.app/mcp'],
    ['localhost:3000/mcp', 'http://localhost:3000/mcp'],
    ['192.168.1.20:8080', 'http://192.168.1.20:8080'],
    ['wss://example.com/mcp', 'wss://example.com/mcp'],
  ])('takes %s as an address', (text, url) => {
    expect(readPastedSource(text)).toEqual({ kind: 'address', url });
  });

  it.each([
    'npx -y @modelcontextprotocol/server-everything',
    'uvx mcp-server-fetch',
    'docker run -i --rm mcp/fetch',
    'python -m my_server',
    'node ./server.js',
    '"C:\\Program Files\\nodejs\\node.exe" server.js',
  ])('takes "%s" as a command', (text) => {
    expect(readPastedSource(text)).toEqual({ kind: 'command', text });
  });

  it.each(['calendar', 'go through my mail', 'docker containers', 'python', 'io.github.owner/repo', 'read web pages'])(
    'searches for "%s"',
    (text) => expect(readPastedSource(text)).toEqual({ kind: 'search', text }),
  );

  it('takes JSON as a config', () => {
    expect(readPastedSource(' {"mcpServers":{}} ')).toEqual({ kind: 'config', text: '{"mcpServers":{}}' });
  });

  it.each([
    ['```json\n{"mcpServers":{}}\n```', '{"mcpServers":{}}'],
    ['"mcpServers": {"a": {}},', '{"mcpServers":{"a":{}}}'],
    ['"notes": {"command": "npx"}', '{"notes":{"command":"npx"}}'],
    ['{\n  // your key\n  "notes": {"url": "https://notes.example/mcp"}, /* more */\n}', '{"notes":{"url":"https://notes.example/mcp"}}'],
  ])('takes the part of a guide that shows a config: %s', (text, config) => {
    expect(readPastedSource(text)).toEqual({ kind: 'config', text: config });
  });

  const appIn = (text: string) => {
    const source = readPastedSource(text);
    return source.kind === 'config' ? (JSON.parse(source.text) as { mcpServers: Record<string, unknown> }).mcpServers : source;
  };
  const NOTES = { command: 'npx', args: ['-y', 'notes'] };

  it.each([
    ['Claude with values', 'claude mcp add --transport stdio --env KEY="a b" notes -- npx -y notes', { ...NOTES, env: { KEY: 'a b' } }],
    ['Claude without a separator', 'claude mcp add notes npx -y notes', NOTES],
    ['Claude on Windows', 'claude mcp add notes -- cmd /c npx -y notes', NOTES],
    ['Claude in several lines', 'claude mcp add notes \\\n  -- npx -y notes', NOTES],
    ['Claude with an address', 'claude mcp add --transport http notes https://notes.example/mcp --header "Authorization: Bearer x:y"', { type: 'http', url: 'https://notes.example/mcp', headers: { Authorization: 'Bearer x:y' } }],
    ['Claude with JSON', `claude mcp add-json notes '{"command":"npx","args":["-y","notes"]}'`, NOTES],
    ['Codex', 'codex mcp add notes --env KEY=1 -- npx -y notes', { ...NOTES, env: { KEY: '1' } }],
    ['the settings of Codex', 'model = "x"\n[mcp_servers.notes]\ncommand = "npx"\nargs = ["-y", "notes"]\n[mcp_servers.notes.env]\nKEY = "1"', { ...NOTES, env: { KEY: '1' } }],
    ['Zed', '{"theme":"One","context_servers":{"notes":{"command":{"path":"npx","args":["-y","notes"],"env":{"KEY":"1"}}}}}', { ...NOTES, env: { KEY: '1' } }],
    ['OpenCode', '{"mcp":{"notes":{"type":"local","command":["npx","-y","notes"],"enabled":false,"environment":{"KEY":"1"}}}}', { ...NOTES, type: 'stdio', env: { KEY: '1' }, disabled: true }],
    ['OpenCode with an address', '{"mcp":{"notes":{"type":"remote","url":"https://notes.example/mcp"}}}', { type: 'http', url: 'https://notes.example/mcp' }],
    ['Visual Studio Code', '{"mcp":{"servers":{"notes":{"command":"cmd","args":["/c","npx","-y","notes"]}}}}', NOTES],
  ])('understands what is written for %s', (_who, text, app) => expect(appIn(text)).toEqual({ notes: app }));

  it.each([
    ['KEY=x OTHER="a b" npx -y notes', { KEY: 'x', OTHER: 'a b' }],
    ['export KEY=x && npx -y notes', { KEY: 'x' }],
    ['$env:KEY = "x"; npx -y notes', { KEY: 'x' }],
    ['$ cmd /c npx -y notes', undefined],
  ])('takes the values that stand before a command: %s', (text, env) => {
    expect(readPastedSource(text)).toEqual({ kind: 'command', text: 'npx -y notes', env });
  });

  it('leaves an app that is named like a place alone', () => {
    expect(readPastedSource('{"mcp":{"command":"npx"}}')).toEqual({ kind: 'config', text: '{"mcp":{"command":"npx"}}' });
  });

  it('takes a command out of a code block', () => {
    expect(readPastedSource('```bash\nnpx -y thing\n```')).toEqual({ kind: 'command', text: 'npx -y thing' });
  });
});
