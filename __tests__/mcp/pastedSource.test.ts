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

  it('takes a command out of a code block', () => {
    expect(readPastedSource('```bash\nnpx -y thing\n```')).toEqual({ kind: 'command', text: 'npx -y thing' });
  });
});
