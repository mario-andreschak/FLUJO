/** What parts of FLUJO besides the chats answer: `GET /api/model` with the answer for what was sent. */
export type Installation = Record<`${'GET' | 'POST'} ${string}`, (sent: unknown) => unknown>;

/** Somebody to answer, somebody to name, a folder with files. */
export const installation: Installation = {
  'GET /api/model': () => [
    { id: 'model-1', name: 'claude', displayName: 'Claude Opus', provider: 'anthropic' },
    { id: 'model-2', name: 'gpt', displayName: 'GPT 6.1', provider: 'openai' },
  ],
  'GET /api/flow': () => [
    { id: 'flow-1', name: 'Sales agent', description: 'Writes offers and follows up on them', nodes: [], edges: [] },
    { id: 'flow-2', name: 'Release check', description: 'Runs every test and writes the notes', nodes: [], edges: [] },
  ],
  'GET /v1/personas': () => [],
  'GET /api/mcp/servers': () => [{ name: 'calendar' }, { name: 'github' }],
  'GET /api/projects': () => ({ projects: [
    { path: 'C:\\work\\shop', name: 'shop' },
    { path: 'C:\\work\\annual-report-for-the-northern-region', name: 'annual-report-for-the-northern-region' },
  ] }),
  'GET /api/workflow-commands': () => ({
    commands: [{ name: 'review-everything', description: 'Reads every changed file with many helpers' }],
  }),
};
