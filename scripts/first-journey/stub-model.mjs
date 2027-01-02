#!/usr/bin/env node
// A local, free stand-in for an AI model that speaks the OpenAI Chat Completions protocol.
// FLUJO still runs its real adapter, flow engine, MCP client, approvals and stores; only the
// model's answers are scripted. Never count a run against it as proof of AI quality.
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { withoutSentLine } from '../compaction-source-task-check.mjs';

export const STUB_MODEL_ID = 'journey-stub';
export const STUB_TEST_REPLY = 'Hello from the local stub model.';
export const STUB_FINAL_PREFIX = 'The tool answered:';
/** Code mode's tool (#1448): a user message that starts "run_tool_script: <program>" runs that program through it. */
export const STUB_SCRIPT_TOOL = 'run_tool_script';
/** Goal turns (#1225) the stub works through before it says the goal is met. */
export const STUB_GOAL_ROUNDS = 2;
export const STUB_GOAL_DONE = 'GOAL ACHIEVED';
export const STUB_CHAT_NAME = 'Chat with the stub model';
/** The stub's words in goal round `round`, before any verdict line. */
export function stubGoalReply(round) {
  return round >= STUB_GOAL_ROUNDS ? `Round ${round}: checked the result again.` : `Round ${round}: made progress.`;
}

/**
 * Models that behave like an AI service does on good and bad days, chosen by the model's name. Any other speed works
 * too: "stand-in-50-words-a-second". A question that names a length ("answer in 3000 words") gets that length.
 */
export const STAND_IN_MODELS = {
  'stand-in-fast': { wordsPerSecond: 200 },
  'stand-in-slow': { wordsPerSecond: 3 },
  'stand-in-many-tools': { wordsPerSecond: 200, toolRounds: 40 },
  'stand-in-error': { fails: true },
  'stand-in-never': { neverAnswers: true },
};

export function standInOf(modelId) {
  const speed = /^stand-in-(\d+)-words-a-second$/.exec(String(modelId))?.[1];
  return speed ? { wordsPerSecond: Number(speed) } : STAND_IN_MODELS[modelId];
}

const PROSE = ('The plan is ready and every step has an owner. First we read the notes, then we compare the numbers with last month '
  + 'and write down what changed. **Two things** stand out: the delivery is a day early, and one invoice is still open. ')
  .split(/(?<= )/);

/** `words` words of plain Markdown, with a paragraph every sixty words. */
export function standInWords(words) {
  return Array.from({ length: words }, (_, index) => PROSE[index % PROSE.length] + ((index + 1) % 60 === 0 ? '\n\n' : ''));
}

function standInMessage(body, { toolRounds = 0 }) {
  const messages = Array.isArray(body.messages) ? body.messages : [];
  const asked = messages.findLastIndex((message) => message.role === 'user');
  const rounds = messages.slice(asked + 1).filter((message) => message.role === 'tool').length;
  if (rounds < toolRounds) {
    const { tool_calls } = planCompletion({ ...body, messages: messages.slice(0, asked + 1) }, { preferredTools: (body.tools ?? []).map((tool) => tool.function.name).filter((name) => !name.startsWith('handoff')) });
    if (tool_calls) return { role: 'assistant', content: null, tool_calls };
  }
  const length = /(\d+) words/.exec(asked < 0 ? '' : text(messages[asked].content))?.[1];
  return { role: 'assistant', content: standInWords(Number(length ?? 400)).join('') };
}

function text(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((part) => (typeof part === 'string' ? part : part?.text ?? '')).join('');
  return content == null ? '' : JSON.stringify(content);
}

/** After a chat's first answer FLUJO asks the same model for the chat's name; that is no turn of the chat. */
export function asksForChatName(systemText) {
  return systemText.includes('You name chats, so that a person finds them again');
}

/**
 * Decide the next assistant message. With tools on offer and no tool result since the last user
 * message, it runs the program of a message that starts "run_tool_script:" in code mode, calls the
 * tool the user named (`use <tool>`), or the first tool whose name ends with a preferred suffix.
 * Once a tool result is in, it answers in words and quotes that result.
 * A FLUJO goal turn ("Goal (round N): …") gets one tool call per round, and from round
 * STUB_GOAL_ROUNDS on the reply ends with the line GOAL ACHIEVED.
 */
export function planCompletion(body, { preferredTools = ['get_allowed_directories', 'list_allowed_directories'] } = {}) {
  const messages = Array.isArray(body?.messages) ? body.messages : [];
  const tools = (Array.isArray(body?.tools) ? body.tools : []).map((tool) => tool?.function ?? tool).filter((tool) => tool?.name);
  const lastUser = messages.map((message, index) => ({ message, index })).filter(({ message }) => message.role === 'user').at(-1);
  const userText = lastUser ? withoutSentLine(text(lastUser.message.content)) : '';
  const since = lastUser ? messages.slice(lastUser.index + 1) : [];
  const toolResult = since.filter((message) => message.role === 'tool').at(-1);
  const goalRound = Number(/^Goal \(round (\d+)\):/.exec(userText)?.[1] ?? 0);
  if (goalRound) {
    const preferred = tools.find((candidate) => preferredTools.some((suffix) => candidate.name === suffix || candidate.name.endsWith(suffix)));
    if (preferred && !toolResult) {
      return {
        role: 'assistant',
        content: null,
        tool_calls: [{ id: `call_${randomUUID().replaceAll('-', '')}`, type: 'function', function: { name: preferred.name, arguments: '{}' } }],
      };
    }
    return {
      role: 'assistant',
      content: goalRound >= STUB_GOAL_ROUNDS ? `${stubGoalReply(goalRound)}\n${STUB_GOAL_DONE}` : stubGoalReply(goalRound),
    };
  }
  if (toolResult) {
    const excerpt = text(toolResult.content).replace(/\s+/g, ' ').trim().slice(0, 300);
    return { role: 'assistant', content: `${STUB_FINAL_PREFIX} ${excerpt}` };
  }
  const call = (name, args = {}) => ({
    role: 'assistant',
    content: null,
    tool_calls: [{ id: `call_${randomUUID().replaceAll('-', '')}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
  });
  // AI models's "Test model" checks a real tool round-trip with this diagnostic tool.
  const diagnostic = tools.find((candidate) => candidate.name.endsWith('verify_tool_round_trip'));
  const requestId = /requestId "([^"]+)"/.exec(userText)?.[1];
  if (diagnostic && requestId) return call(diagnostic.name, { requestId, payload: { values: [2, 3] } });

  const program = new RegExp(`^\\s*${STUB_SCRIPT_TOOL}:\\s*([\\s\\S]+)$`).exec(userText)?.[1].trim();
  if (program && tools.some((candidate) => candidate.name === STUB_SCRIPT_TOOL)) return call(STUB_SCRIPT_TOOL, { code: program });

  const named = /\buse\s+(?:the\s+)?(?:tool\s+)?[`"']?([A-Za-z0-9_.:-]+)/i.exec(userText)?.[1];
  const tool = (named && tools.find((candidate) => candidate.name === named || candidate.name.endsWith(`_${named}`) || candidate.name.endsWith(`__${named}`)))
    ?? tools.find((candidate) => preferredTools.some((suffix) => candidate.name === suffix || candidate.name.endsWith(suffix)));
  if (tool && userText) return call(tool.name);
  return { role: 'assistant', content: STUB_TEST_REPLY };
}

export function send(response, status, payload) {
  response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(payload));
}

/** The JSON a request carries, or undefined for an empty one. */
export async function json(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const body = Buffer.concat(chunks).toString('utf8');
  return body ? JSON.parse(body) : undefined;
}

function deltaOf(message) {
  return message.tool_calls
    ? { role: 'assistant', content: null, tool_calls: message.tool_calls.map((call, index) => ({ ...call, index })) }
    : { role: 'assistant', content: message.content };
}

/** Calls `write` with the next words as they are due, until all are out or the reader has gone. */
async function speak(answer, wordsPerSecond, response, write) {
  const words = answer.split(/(?<=\s)(?=\S)/);
  const started = performance.now();
  for (let said = 0; said < words.length && !response.destroyed;) {
    const due = Math.min(words.length, Math.floor((performance.now() - started) / 1000 * wordsPerSecond) + 1);
    if (due > said) write(words.slice(said, due).join(''));
    said = due;
    await sleep(Math.max(15, 1000 / wordsPerSecond));
  }
}

/**
 * `plan` says the next message, now or later. `serve(url, request, response)` answers further addresses of the same
 * server; it returns true when it did.
 * @param {{
 *   port?: number, host?: string, onEvent?: (event: Record<string, unknown>) => void, plan?: (body: any) => unknown,
 *   serve?: (url: URL, request: import('node:http').IncomingMessage, response: import('node:http').ServerResponse) => unknown,
 * }} [options]
 */
export async function startStubModel({ port = 0, host = '127.0.0.1', onEvent = () => {}, plan = planCompletion, serve = () => false } = {}) {
  const events = [];
  const record = (event) => {
    const entry = { at: new Date().toISOString(), ...event };
    events.push(entry);
    if (events.length > 500) events.shift();
    onEvent(entry);
  };
  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url, 'http://stub.invalid');
      const route = url.pathname.replace(/\/+$/, '');
      if (request.method === 'GET' && (route === '/v1/models' || route === '/models')) {
        send(response, 200, {
          object: 'list',
          data: [STUB_MODEL_ID, ...Object.keys(STAND_IN_MODELS)].map((id) => ({ id, object: 'model', created: 0, owned_by: 'flujo-first-journey' })),
        });
        return;
      }
      if (await serve(url, request, response)) return;
      if (request.method !== 'POST' || !(route === '/v1/chat/completions' || route === '/chat/completions')) {
        send(response, 404, { error: { message: `The stub model only serves /v1/models and /v1/chat/completions, not ${request.method} ${route}.` } });
        return;
      }
      const body = await json(request) ?? {};
      const standIn = standInOf(body.model);
      if (standIn?.fails) {
        send(response, 500, { error: { message: 'The stand-in AI is out of order, as asked.', type: 'server_error' } });
        return;
      }
      if (standIn?.neverAnswers) return;
      const naming = asksForChatName(text(body.messages?.[0]?.content));
      const message = naming ? { role: 'assistant', content: STUB_CHAT_NAME } : standIn ? standInMessage(body, standIn) : await plan(body);
      record({
        kind: naming ? 'chat-name' : 'completion',
        model: body.model,
        offeredTools: (body.tools ?? []).length,
        calledTools: message.tool_calls?.map((call) => call.function.name) ?? [],
        answered: typeof message.content === 'string',
      });
      const identity = { id: `chatcmpl-${randomUUID()}`, created: Math.floor(Date.now() / 1000), model: body.model || STUB_MODEL_ID };
      const usage = { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 };
      const finishReason = message.tool_calls ? 'tool_calls' : 'stop';
      if (body.stream) {
        response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
        const emit = (chunk) => response.write(`data: ${JSON.stringify({ ...identity, object: 'chat.completion.chunk', ...chunk })}\n\n`);
        if (standIn && !message.tool_calls) {
          await speak(message.content, standIn.wordsPerSecond, response,
            (content) => emit({ choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }] }));
        } else emit({ choices: [{ index: 0, delta: deltaOf(message), finish_reason: null }] });
        emit({ choices: [{ index: 0, delta: {}, finish_reason: finishReason }] });
        if (body.stream_options?.include_usage) emit({ choices: [], usage });
        response.end('data: [DONE]\n\n');
        return;
      }
      if (standIn && !message.tool_calls) await speak(message.content, standIn.wordsPerSecond, response, () => {});
      send(response, 200, { ...identity, object: 'chat.completion', choices: [{ index: 0, message, finish_reason: finishReason }], usage });
    } catch (error) {
      record({ kind: 'error', message: String(error?.message ?? error) });
      if (!response.headersSent) send(response, 400, { error: { message: String(error?.message ?? error) } });
      else response.end();
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });
  const { port: chosen } = server.address();
  return {
    url: `http://${host}:${chosen}/v1`,
    events,
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => { server.close(resolve); });
    },
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const portArg = process.argv.find((arg) => arg.startsWith('--port='));
  const stub = await startStubModel({
    port: portArg ? Number(portArg.slice('--port='.length)) : 0,
    onEvent: (event) => console.log(JSON.stringify(event)),
  });
  console.log(`Stub model ready at ${stub.url} (model "${STUB_MODEL_ID}", no API key needed). Stop with Ctrl+C.`);
  const stop = () => { void stub.close().then(() => process.exit(0)); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
