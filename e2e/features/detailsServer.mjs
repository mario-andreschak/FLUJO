
/** What the server answers about the chat of createDetailsDemo besides its talk. */

const MINUTE = 60_000;
const json = body => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });

const page = 'app/page.tsx';
const change = (shown, kind, facts = {}) => ({
  path: `/work/shop/${shown}`, shown, kind, size: 420, at: Date.now() - 14 * MINUTE,
  canComeBack: true, isChangedSince: false, isUnsure: false, isThere: kind !== 'deleted', ...facts,
});
const files = [
  change(page, 'changed', { added: 4, removed: 1 }), change('public/start.webp', 'new'),
  change('app/old-scripts-that-nobody-needs-any-more.ts', 'deleted', { removed: 2 }),
];
const steps = [{
  id: 1, at: Date.now() - 14 * MINUTE, kind: 'changed', node: 'Work', isBack: false, added: 4, removed: 1,
  lines: [
    { kind: 'same', number: 1, text: 'export default function Page() {' }, { kind: 'same', number: 2, text: '  return (' },
    { kind: 'removed', number: 3, text: '    <img src="/start.png" />' }, { kind: 'added', number: 3, text: '    <picture>' },
    { kind: 'added', number: 4, text: '      <source srcSet="/start-small.webp" media="(max-width: 600px)" />' },
    { kind: 'added', number: 5, text: '      <img src="/start.webp" width={1200} height={630} alt="The start page of the shop, with the newest things first" />' },
    { kind: 'added', number: 6, text: '    </picture>' }, { kind: 'same', number: 7, text: '  );' }, { kind: 'same', number: 8, text: '}' },
  ],
}];

function requestAnswer(entry) {
  const genericWire = [
    { role: 'system', content: 'You make web pages fast. Measure before and after every change.' },
    { role: 'user', content: 'Make the start page faster. A phone should show it in under two seconds.' },
    {
      role: 'assistant', content: 'I measure first.',
      tool_calls: [{ id: 'measure', type: 'function', function: { name: 'run_command', arguments: '{"command":"npm run measure"}' } }],
    },
    { role: 'tool', tool_call_id: 'measure', content: 'First view after 4.8 s' },
  ];
  const bytes = Buffer.from(JSON.stringify({
    version: 2, entry, media: [], counts: { threaded: 34, sent: 4, folded: 30, scopedOut: 0, handoffStripped: 0 },
    canonicalMessages: [], genericWire, sdkRequest: { model: entry.modelName, max_tokens: 32_000, messages: genericWire },
  }));
  const body = [
    { kind: 'chunk', data: bytes.toString('base64') },
    { kind: 'end', bytes: bytes.length },
  ].map(record => `${JSON.stringify(record)}\n`).join('');
  return { status: 200, headers: { 'X-Flujo-Model-Turn-Format': 'json-chunks-v1' }, body };
}

const agent = {
  id: 'web-pages', name: 'Web pages',
  nodes: [['start', 'start', 'Start'], ['plan', 'process', 'Plan'], ['work', 'process', 'Work'], ['end', 'finish', 'Done']]
    .map(([id, type, label], index) => ({ id, type, position: { x: 0, y: index * 160 }, data: { label, type, properties: {} } })),
  edges: [['start', 'plan'], ['plan', 'work'], ['work', 'end']]
    .map(([source, target]) => ({ id: `${source}-${target}`, source, target, data: { edgeType: 'standard' } })),
};

/** With `isPaused` the debugger holds the chat before a tool. */
export async function answerForDetails(page, { isPaused = false } = {}) {
  const now = Date.now();
  const chat = 'details';
  let goal = {
    id: 'goal', conversationId: chat, text: 'The start page shows on a phone in under two seconds.', state: 'active',
    createdAt: now - 21 * MINUTE, updatedAt: now, rounds: 3, quietRounds: 0, failedRounds: 0,
    lastNote: 'The pictures are small now. The scripts are next.',
  };
  let isPauseAsked = false;
  const requests = Array.from({ length: 24 }, (_, index) => ({
    id: `request-${index}`, conversationId: chat, node: index % 3 ? { nodeId: 'work', nodeName: 'Work' } : { nodeId: 'plan', nodeName: 'Plan' },
    modelId: 'demo', modelName: index % 3 ? 'claude-sonnet-5' : 'claude-opus-5', adapter: 'anthropic', operation: 'messages.stream',
    timestamp: now - (24 - index) * MINUTE, outcome: index === 23 ? 'running' : index === 9 ? 'error' : 'completed',
    attempt: index === 10 ? 2 : 1, canonicalMessageCount: index + 4, wireMessageCount: index + 4, mediaCount: 0, archiveVersion: 2,
  }));
  const team = {
    teamId: 'team', conversationId: chat, title: 'Faster start page', goal: 'Make the start page fast', status: 'working',
    createdAt: now - 12 * MINUTE, checklist: '3 of 5', members: [
      { name: 'lead', role: 'lead', state: 'working', childConversationId: 'lead', turns: 4, unread: 0 },
      { name: 'reviewer', role: 'reviewer', state: 'waiting', childConversationId: 'reviewer', turns: 2, unread: 0 },
    ], tasks: [], messages: [],
  };
  const workflow = {
    runId: 'workflow', conversationId: chat, name: 'Check every page', phases: [{ title: 'Measure' }, { title: 'Compare' }],
    enteredPhases: ['Measure', 'Compare'], status: 'running', helperCount: 3, usage: { inputTokens: 48_200, outputTokens: 5_100 },
    helpers: [
      { position: 0, kind: 'agent', label: 'Start page', phase: 'Measure', state: 'completed', childConversationId: 'pictures', startedAt: now - 9 * MINUTE, endedAt: now - 7 * MINUTE },
      { position: 1, kind: 'agent', label: 'Cart', phase: 'Measure', state: 'completed', childConversationId: 'scripts', startedAt: now - 9 * MINUTE, endedAt: now - 6 * MINUTE },
      { position: 2, kind: 'agent', label: 'Both together', phase: 'Compare', state: 'running', startedAt: now - 2 * MINUTE },
    ],
    logs: [], createdAt: now - 10 * MINUTE, updatedAt: now,
  };
  const resources = [
    { id: 'report', kind: 'text', name: 'before-and-after.md', mimeType: 'text/markdown', size: 4_800, createdAt: now - 13 * MINUTE, producedBy: { source: 'capture', nodeName: 'Work' } },
  ].map(resource => ({ uri: `flujo://run/${chat}/${resource.id}`, conversationId: chat, encoding: 'utf8', readBy: [], ...resource }));
  const trace = ['Plan', 'Work'].map((nodeName, stepIndex) => ({
    stepIndex, nodeId: nodeName.toLowerCase(), nodeType: 'process', nodeName, timestamp: new Date(now - (3 - stepIndex) * MINUTE).toISOString(),
    actionTaken: stepIndex ? 'TOOL_CALL' : 'plan-work', stateBefore: { messageCount: 4 + stepIndex }, stateAfter: { messageCount: 5 + stepIndex },
    prepResultSnapshot: { currentPrompt: 'You make web pages fast.' }, execResultSnapshot: { success: true, content: 'I measure first.' },
  }));
  const boundary = {
    operation: 'tool', phase: 'before', timestamp: new Date(now - MINUTE).toISOString(), nodeId: 'work', stateSnapshot: { messageCount: 6 },
    toolCalls: [{ id: 'measure', type: 'function', function: { name: 'run_command', arguments: JSON.stringify({ command: 'npm run measure', pages: Array.from({ length: 200 }, (_, index) => `page-${index}`) }) } }],
  };

  const seen = [];
  const answers = {
    goal: () => json({ goal }),
    workflows: () => json({ runs: [workflow] }),
    resources: () => json({ resources }),
    files: asked => json(asked.has('path') ? { steps } : { files, isElsewhere: true, goesOn: false }),
    'model-turns': () => json({ conversationId: chat, turns: requests }),
    'debug/state': () => json({
      status: isPaused ? 'paused_debug' : 'completed',
      breakpoints: isPaused ? ['work'] : [],
      debugState: {
        flowId: agent.id, flowSnapshot: agent, title: chat, updatedAt: now, messages: [], currentNodeId: 'work',
        trackingInfo: { nodeExecutionTracker: [] }, debugPauseRequested: isPauseAsked,
        ...(isPaused ? { status: 'paused_debug', executionTrace: trace, debugBoundary: { ...boundary, index: 1 } } : {}),
      },
    }),
    '': () => json({
      id: chat, title: chat, messages: [],
      usage: { promptTokens: 184_300, completionTokens: 9_420, totalTokens: 193_720, cacheReadTokens: 151_000, costUsd: 0.4127,
        byNode: {
          plan: { promptTokens: 21_100, completionTokens: 1_220, totalTokens: 22_320, costUsd: 0.0914 },
          work: { promptTokens: 163_200, completionTokens: 8_200, totalTokens: 171_400, cacheReadTokens: 151_000, costUsd: 0.3213 },
        },
      },
      contextInfo: { totalTokens: 48_200, contextWindow: 200_000, modelDisplayName: 'claude-sonnet-5' },
    }),
  };
  await page.route(url => url.pathname === `/api/flow/${agent.id}`, route => route.fulfill(json(agent)));
  await page.route(url => url.pathname.startsWith('/api/ultrateam'), route => {
    const { pathname } = new URL(route.request().url());
    if (pathname.endsWith('/events')) return route.fulfill(json({ events: [], cursor: '0', more: false }));
    return route.fulfill(json(pathname === '/api/ultrateam' ? { teams: [team] } : { team }));
  });
  await page.route(url => url.pathname.startsWith('/v1/chat/conversations/'), async route => {
    const request = route.request();
    const [id, ...rest] = new URL(request.url()).pathname.slice('/v1/chat/conversations/'.length).split('/');
    const path = rest.join('/');
    seen.push(`${request.method()} ${id}/${path}`);
    if (path === 'goal' && request.method() !== 'GET') {
      const change = request.postDataJSON();
      if (request.method() === 'DELETE') goal = null;
      else if (request.method() === 'POST') goal = { ...(goal ?? { id: 'goal', rounds: 0 }), text: change.text, state: 'active' };
      else goal = change.action === 'pause' ? { ...goal, state: 'paused', pause: { reason: 'person', at: now } } : { ...goal, state: 'active', pause: undefined };
      return route.fulfill(json({ goal, running: false }));
    }
    if (path === 'debug/attach') {
      isPauseAsked = request.method() === 'POST';
      return route.fulfill(json({ paused: false }));
    }
    const inspected = /^model-turns\/([^/]+)$/.exec(path)?.[1];
    if (inspected) return route.fulfill(requestAnswer(requests.find(entry => entry.id === inspected)));
    const answer = answers[path];
    return answer && (id === chat || (path === '' && ['pictures', 'scripts'].includes(id))) ? route.fulfill(answer(new URL(request.url()).searchParams)) : route.fallback();
  });
  return { seen };
}
