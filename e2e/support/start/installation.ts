import type { Installation } from '../installation';

const website = '/home/person/projects/website';
const git = {
  repoRoot: website, branch: 'main', head: '3f1c2ab', changes: 0, upstream: null, ahead: 0, behind: 0,
  branches: ['main', 'new-look'], remoteBranches: [],
  worktrees: [{ path: website, branch: 'main', head: '3f1c2ab', main: true, managed: false }],
};
const signIns = {
  'claude-subscription': { id: 'claude', name: 'sonnet', displayName: 'Claude Sonnet', provider: 'claude-subscription', ApiKey: '' },
  'antigravity-cli': { id: 'antigravity', name: 'gemini', displayName: 'Gemini', provider: 'antigravity-cli', ApiKey: '' },
};
const agent = (id: string, name: string, description: string, steps: string[]) => ({
  id, name, description, edges: [],
  nodes: steps.map((label, index) => ({
    id: `${id}-${index}`, type: 'process', position: { x: 0, y: index * 160 }, data: { label, type: 'process', properties: {} },
  })),
});
const tools = ['search_files', 'read_file', 'write_file', 'send_message']
  .map(name => ({ name, description: `What ${name.replace('_', ' ')} does`, inputSchema: { type: 'object' } }));

/** An installation that is made up. `isNew` has no AI yet, only sign-ins on the computer. */
export function createInstallation({ isNew }: { isNew: boolean }): Installation {
  const ais: object[] = isNew ? [] : [
    { ...signIns['claude-subscription'], favorite: true },
    { id: 'chatgpt', name: 'gpt', displayName: 'ChatGPT', provider: 'codex', ApiKey: '' },
    { id: 'local', name: 'local', displayName: 'A model with a rather long name that runs on this computer', provider: 'ollama', ApiKey: '' },
  ];
  return {
    'GET /api/model': () => ais,
    'POST /api/model': model => {
      ais.push(model as object);
      return model;
    },
    'GET /api/model/subscriptions': () => ({ added: [], subscriptions: [
      { provider: 'codex', found: true, ready: false, next: 'check-sign-in' },
      { provider: 'claude-subscription', found: true, ready: true },
      { provider: 'antigravity-cli', found: true, ready: false, next: 'check-sign-in' },
    ] }),
    'POST /api/model/subscriptions': sent => ({ model: signIns[(sent as { provider: keyof typeof signIns }).provider] }),
    'GET /api/setup/ai-cli': () => ({ oneClickInstall: true }),
    'GET /api/local-models/capability': () => ({
      ollamaReachable: true, ollamaUrl: 'http://localhost:11434', isOllamaHere: true, totalRamBytes: 64e9, freeDiskBytes: 200e9,
      installedModels: ['qwen3-coder:30b'], offers: [], leastRamBytes: 7e9, loading: [], passedOn: [], wholeContext: ['qwen3-coder:30b', 'a-model-with-a-rather-long-name-that-runs-here:120b-instruct'],
    }),
    'GET /api/flow': () => [
      agent('agent-mail', 'Mail helper', 'Sorts the mail and drafts answers', ['Read the mail', 'Draft the answers']),
      agent('agent-shop', 'Shop', 'Looks after the orders', ['Look', 'Answer']),
    ],
    'GET /v1/personas': () => [{ id: 'memory-ida', name: 'Ida', mission: 'Knows the company and its customers', lifecycleState: 'idle' }],
    'GET /api/mcp/servers': () => [{ name: 'files' }, { name: 'mail' }],
    'GET /api/mcp/servers/files/status': () => ({ status: 'connected' }),
    'GET /api/mcp/servers/mail/status': () => ({ status: 'requires_authentication' }),
    'GET /api/mcp/servers/files/tools': () => ({ tools }),
    'GET /api/mcp/servers/mail/tools': () => ({ tools }),
    'GET /api/projects': () => ({ projects: [{ path: website, name: 'website', git }] }),
    'GET /api/browse': () => ({
      path: '/home/person', parent: '/home', home: '/home/person', drives: [],
      entries: ['documents', 'pictures', 'projects'].map(name => ({ name, path: `/home/person/${name}`, isDirectory: true })),
    }),
  };
}
