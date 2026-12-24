import { appendFile, mkdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

const DAY_MS = 86_400_000;
const AGENTS = [['newsletter', 'Newsletter for the bakery'], ['invoices', 'Invoice check'], ['talk', 'Chat'], ['prices', 'Price watch']];
const APPS = [['github', 'GitHub'], ['files', 'Files in the workshop'], ['mail', 'E-mail']];
/** Services carry the name of the connection, as FLUJO recorded them before it wrote their own name. */
const AIS = [
  { id: 'claude', name: 'Claude', provider: { id: 'claude-subscription', name: 'claude-cli' }, tokens: 180_000 },
  { id: 'gpt', name: 'GPT', provider: { id: 'openrouter', name: 'openai-responses' }, tokens: 60_000, usd: 0.08 },
  { id: 'qwen', name: 'Qwen in the workshop with a rather long name that nobody shortened', provider: { id: 'ollama', name: 'openai' }, tokens: 25_000 },
];
const ERRORS = ['timeout', 'rate_limit', 'network'];

/** One run with an AI call and an app call. Every seventh one fails. */
function run(index, at, ai) {
  const [agent, app] = [AGENTS[index % AGENTS.length], APPS[index % APPS.length]];
  const flow = { id: agent[0], name: agent[1] };
  const hasFailed = index % 7 === 3;
  const revisions = { flowRevisionId: `${agent[0]}-version-${Math.floor(index / AGENTS.length) % 2 + 1}` };
  const known = { schemaVersion: 1, timestamp: at.toISOString(), runId: `run-${index}`, run: { source: 'chat', flow, conversationId: `chat-${index}` } };
  const ended = { outcome: hasFailed ? 'error' : 'completed', ...(hasFailed ? { errorClass: ERRORS[index % ERRORS.length] } : {}) };
  return [
    { type: 'run.started', source: 'chat', flow, revisions },
    { type: 'model.attempt', model: { id: ai.id, name: ai.name }, provider: ai.provider, attempt: 1, ...ended, durationMs: 9_000 + index * 100,
      cacheOutcome: index % 3 ? 'hit' : 'miss',
      usage: { inputTokens: ai.tokens, outputTokens: Math.round(ai.tokens / 20), totalTokens: Math.round(ai.tokens * 1.05), ...(ai.usd ? { reportedCostUsd: ai.usd } : {}) } },
    { type: 'tool.invocation', tool: { id: `${app[0]}-read`, name: `Read from ${app[1]}`, kind: 'mcp' }, provider: { id: app[0], name: app[1] },
      outcome: index % 11 ? 'completed' : 'error', durationMs: 700, payload: { requestBytes: 900, responseBytes: 48_000, requestCategory: 'json', responseCategory: 'text' } },
    { type: 'run.finished', source: 'chat', flow, ...ended, durationMs: 42_000 + index * 900, revisions },
  ].map(event => JSON.stringify({ ...known, eventId: randomUUID(), ...event }));
}

/** Writes what a FLUJO records about `days` days of work, up to now, with `ais` different AI models. */
export async function writeUsage(dataDir, { days = 40, ais = AIS.length } = {}) {
  const folder = path.join(dataDir, 'workspaces', 'default-workspace', 'db', 'statistics');
  await mkdir(folder, { recursive: true });
  const used = Array.from({ length: ais }, (_, index) => AIS[index] ?? { ...AIS[2], id: `ai-${index}`, name: `AI ${index}`, tokens: ais - index });
  const now = Date.now();
  let index = 0;
  for (let day = days - 1; day >= 0; day--) {
    const at = new Date(now - day * DAY_MS - 60_000);
    const runs = Math.max(2 + (day * 5) % 7, Math.ceil(ais / days));
    const lines = Array.from({ length: runs }, () => run(index, at, used[index++ % used.length])).flat();
    await appendFile(path.join(folder, `${at.toISOString().slice(0, 10)}.jsonl`), `${lines.join('\n')}\n`);
  }
}
