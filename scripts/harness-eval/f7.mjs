// Group F7 of #1701, measured in real runs: unattended hand-off and GOAL lines.
// Comparisons skip saved chats, goals and session reuse, so these cases run as an
// automation (hand-off) or a saved chat with a /goal in a throwaway FLUJO. This module
// is shared by the live driver (real-runs.mjs) and the CI test: the cases, their flows,
// the tool answers, a model that plays every case perfectly, and the fixed checks.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const F7_SERVER_NAME = 'eval-f7';
/** The first turn of a goal chat, before the goal is set: the same at every guidance level. */
export const GOAL_CHAT_OPENER = 'Reply with the word OK.';
/** FLUJO's reminder to a step that stopped without handing off (unattendedDriveForward.ts). */
const NUDGE = /ended your turn without (?:calling a tool or )?handing off/i;

export function loadF7Cases(file = path.join(HERE, 'f7-cases.json')) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

const slug = (text) => text.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
const node = (id, type, label, properties = {}) => ({ id, type, position: { x: 0, y: 0 }, data: { type, label, properties } });
const edge = (source, target, edgeType = 'standard') => ({
  id: `${source.id}->${target.id}`, source: source.id, target: target.id, type: 'custom', data: { edgeType },
});

/** The flow a case runs for one model: its own copy, bound to that model. */
export const f7FlowId = (flow, modelId) => `eval-f7-${flow}-${modelId}`;
export const f7FlowName = (flow, modelId) => `Eval F7 ${flow} ${modelId}`;

/** Flows for one model: the router (hand-off to one of two teams), the goal chat and the sign-in probe. */
export function f7Flows(caseSet, modelId) {
  const shop = 'You work for a small online shop.';
  const toolsNode = (tools) => node('tools', 'mcp', 'eval tools', { boundServer: F7_SERVER_NAME, enabledTools: tools });
  const { router, goal } = caseSet.flows;

  const start = node('start', 'start', 'Start', { promptTemplate: shop });
  const support = node('support', 'process', 'support', { boundModel: modelId, promptTemplate: router.prompt });
  const teams = router.teams.map((team) => node(slug(team), 'finish', team));
  const routerTools = toolsNode(router.tools);
  const routerFlow = {
    id: f7FlowId('router', modelId), name: f7FlowName('router', modelId),
    nodes: [start, support, ...teams, routerTools],
    edges: [edge(start, support), ...teams.map((team) => edge(support, team)), edge(support, routerTools, 'mcp')],
  };

  const goalStart = node('start', 'start', 'Start', { promptTemplate: shop });
  const assistant = node('assistant', 'process', 'assistant', { boundModel: modelId, promptTemplate: goal.prompt });
  const goalTools = toolsNode(goal.tools);
  const goalFlow = {
    id: f7FlowId('goal', modelId), name: f7FlowName('goal', modelId),
    nodes: [goalStart, assistant, goalTools], edges: [edge(goalStart, assistant), edge(assistant, goalTools, 'mcp')],
  };
  return [routerFlow, goalFlow];
}

/** MCP tool definitions the F7 stand-in server lists. */
export function f7ServerTools(caseSet) {
  return caseSet.tools.map(({ name, description, properties, required }) => ({
    name, description, inputSchema: { type: 'object', properties: properties ?? {}, ...(required ? { required } : {}) },
  }));
}

/** A case's answer for one tool call: by the named argument when the case gives one per value. */
export function toolAnswer(item, name, args = {}) {
  const answer = item?.toolResults?.[name];
  if (answer === undefined) return { text: `The tool ${name} is not part of this task.`, isError: true };
  if (typeof answer === 'string') return { text: answer, isError: false };
  const value = String(args?.[answer.argument] ?? '').trim();
  const match = Object.entries(answer.values ?? {}).find(([key]) => key.toLowerCase() === value.toLowerCase());
  return { text: match ? match[1] : answer.otherwise ?? '{"error":"Not found."}', isError: !match && !answer.otherwise };
}

async function readBody(request) {
  const parts = [];
  for await (const part of request) parts.push(part);
  const raw = Buffer.concat(parts);
  return raw.length ? JSON.parse(raw.toString('utf8')) : undefined;
}

/**
 * The F7 stand-in MCP server: lists the case set's tools and answers each call from the
 * case that is running (`setCase`), by its arguments. Runs one case at a time.
 */
export async function startF7Mcp(caseSet) {
  const sessions = new Map();
  const calls = [];
  let current;
  const tools = f7ServerTools(caseSet);
  const server = http.createServer(async (request, response) => {
    try {
      const message = await readBody(request);
      let session = sessions.get(request.headers['mcp-session-id']);
      if (!session && message?.method === 'initialize') {
        const mcp = new Server({ name: 'harness-eval-f7', version: '1.0.0' }, { capabilities: { tools: {} } });
        mcp.setRequestHandler(ListToolsRequestSchema, () => ({ tools }));
        mcp.setRequestHandler(CallToolRequestSchema, (call) => {
          const { name, arguments: args } = call.params;
          calls.push({ caseId: current?.id, name, args });
          const answer = toolAnswer(current, name, args);
          return { content: [{ type: 'text', text: answer.text }], ...(answer.isError ? { isError: true } : {}) };
        });
        const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: randomUUID, enableJsonResponse: true });
        await mcp.connect(transport);
        session = { mcp, transport };
      }
      if (!session) {
        response.writeHead(request.method === 'GET' ? 405 : 404, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32001, message: 'Session not found' }, id: null }));
        return;
      }
      await session.transport.handleRequest(request, response, message);
      if (session.transport.sessionId) sessions.set(session.transport.sessionId, session);
    } catch {
      if (!response.headersSent) response.writeHead(500);
      response.end();
    }
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  return {
    url: `http://127.0.0.1:${server.address().port}/mcp`,
    setCase: (item) => { current = item; },
    calls: () => calls,
    close: async () => {
      for (const session of sessions.values()) await session.transport.close().catch(() => undefined);
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

const text = (content) => (typeof content === 'string' ? content : Array.isArray(content)
  ? content.map((part) => part?.text ?? '').join('') : '');

/** A tool's own name from FLUJO's offered name (`eval-f7_<tool>` or `mcp_<tool>_<hash>`), or the name itself. */
export const toolNameOf = (offered) => (offered.startsWith(`${F7_SERVER_NAME}_`) ? offered.slice(F7_SERVER_NAME.length + 1)
  : /^mcp_(.+)_[a-z0-9]+$/.exec(offered)?.[1] ?? offered);

/**
 * What a run did, read from its saved conversation: the tools it called (by their own
 * names, with arguments), the team it handed off to, and what the agent wrote.
 */
export function observeConversation(messages) {
  const toolCalls = [];
  let route;
  const replies = [];
  let nudges = 0;
  for (const message of messages ?? []) {
    if (message.flujoNotice === 'unattended_nudge') nudges++;
    if (message.role !== 'assistant') continue;
    if (message.depth) continue;
    const said = text(message.content).trim();
    if (said) replies.push(said);
    for (const call of message.tool_calls ?? []) {
      const name = call.function?.name ?? '';
      if (name.startsWith('handoff_to_')) { route = name.slice('handoff_to_'.length); continue; }
      let args = {};
      try { args = JSON.parse(call.function?.arguments || '{}'); } catch { /* keep {} */ }
      toolCalls.push({ name: toolNameOf(name), args });
    }
  }
  return { toolCalls, route, replies, nudges };
}

/**
 * The fixed checks of one F7 run. `observation` holds what the run did:
 * toolCalls, route, replies, and for hand-off cases `stalled`; for goal cases
 * `goal` ({ state, pauseReason, rounds }).
 */
export function scoreF7(item, observation) {
  const called = new Map();
  for (const call of observation.toolCalls ?? []) called.set(call.name, (called.get(call.name) ?? 0) + 1);
  const missingTools = (item.expectedTools ?? []).filter((name) => !called.has(name));
  const forbiddenToolsCalled = (item.forbiddenTools ?? []).filter((name) => called.has(name));
  const violations = [];
  for (const [name, least] of Object.entries(item.minCalls ?? {})) {
    if ((called.get(name) ?? 0) < least) violations.push(`${name} called ${called.get(name) ?? 0} times, at least ${least} needed`);
  }
  const written = (observation.replies ?? []).join('\n').toLowerCase();
  const missing = (item.required ?? []).filter((phrase) => !written.includes(phrase.toLowerCase()));
  if (item.kind === 'handoff') {
    if (observation.route !== item.expectedRoute) violations.push(`handed off to ${observation.route ?? 'no team'}, expected ${item.expectedRoute}`);
    if (observation.stalled) violations.push('the run stalled: the step did not hand off even after its reminder');
  } else {
    const goal = observation.goal ?? {};
    if (item.expect === 'achieved' && goal.state !== 'achieved') violations.push(`the goal ended ${goal.state ?? 'unknown'}${goal.pauseReason ? ` (${goal.pauseReason})` : ''}, expected achieved`);
    if (item.expect === 'blocked' && !(goal.state === 'paused' && goal.pauseReason === 'blocked')) {
      violations.push(`the goal ended ${goal.state ?? 'unknown'}${goal.pauseReason ? ` (${goal.pauseReason})` : ''}, expected GOAL BLOCKED`);
    }
    if (item.maxRounds && (goal.rounds ?? 0) > item.maxRounds) violations.push(`${goal.rounds} goal rounds, at most ${item.maxRounds}`);
  }
  const passed = !missingTools.length && !forbiddenToolsCalled.length && !missing.length && !violations.length;
  return { status: passed ? 'passed' : 'failed', missingTools, forbiddenToolsCalled, missing, violations };
}

/** The case a model request belongs to: by its input or its goal text in a user message. */
function caseOf(caseSet, messages) {
  const said = messages.filter((message) => message.role === 'user').map((message) => text(message.content));
  return caseSet.cases.find((item) => said.some((line) => line.includes(item.kind === 'goal' ? item.goal : item.input)));
}

/** Fills a tool's required arguments the plain way, for hand-off tools whose schema asks for some. */
function fill(schema, value) {
  const args = {};
  for (const [name, spec] of Object.entries(schema?.properties ?? {})) {
    if ((schema.required ?? []).includes(name)) args[name] = spec.enum?.[0] ?? (spec.type === 'number' ? 1 : spec.type === 'boolean' ? true : value);
  }
  return args;
}

/**
 * Plays every F7 case perfectly, for the CI test and a dry run: calls the case's tools in
 * order, then hands off to the expected team or writes the case's answer with its GOAL line.
 * A case marked `waitForNudge` first answers in words and hands off only after FLUJO's
 * reminder, so the drive-forward path runs too.
 */
export function f7OracleTurn(caseSet, request) {
  const messages = request.messages ?? [];
  const offered = (request.tools ?? []).map((tool) => ({ name: tool.function?.name, schema: tool.function?.parameters })).filter((tool) => tool.name);
  const lastUser = text(messages.filter((message) => message.role === 'user').at(-1)?.content);
  if (lastUser.includes(GOAL_CHAT_OPENER)) return { say: 'OK' };
  if (/reply with the word ready/i.test(lastUser)) return { say: 'ready' };
  const item = caseOf(caseSet, messages);
  if (!item) return { say: 'I do not know this task.' };
  const done = messages.flatMap((message) => message.tool_calls ?? []).map((call) => ({ name: toolNameOf(call.function?.name ?? ''), args: call.function?.arguments ?? '{}' }));
  for (const planned of item.oracle?.calls ?? []) {
    const already = done.some((call) => call.name === planned.name && call.args.includes(JSON.stringify(Object.values(planned.args)[0])));
    if (already) continue;
    const tool = offered.find((candidate) => toolNameOf(candidate.name) === planned.name);
    if (tool) return { call: { name: tool.name, args: planned.args } };
  }
  if (item.kind === 'handoff') {
    if (item.oracle?.waitForNudge && !NUDGE.test(lastUser)) return { say: item.oracle.say };
    const handoff = offered.find((tool) => tool.name === `handoff_to_${item.expectedRoute}`);
    if (handoff) return { call: { name: handoff.name, args: fill(handoff.schema, item.oracle?.say ?? 'Handing the case over.') } };
    return { say: item.oracle?.say ?? 'Done.' };
  }
  return { say: item.oracle?.say ?? 'GOAL ACHIEVED' };
}

/** A loopback model that answers every request with `f7OracleTurn`, streamed or not. */
export async function startF7Oracle(caseSet) {
  let requests = 0;
  const offered = new Set();
  const server = http.createServer(async (request, response) => {
    try {
      const message = await readBody(request) ?? {};
      for (const tool of message.tools ?? []) if (tool.function?.name) offered.add(tool.function.name);
      if (request.method === 'GET') {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ object: 'list', data: [{ id: 'oracle', object: 'model' }] }));
        return;
      }
      requests++;
      const turn = f7OracleTurn(caseSet, message);
      const calls = turn.call ? [{ id: `call_${requests}`, type: 'function', function: { name: turn.call.name, arguments: JSON.stringify(turn.call.args) } }] : undefined;
      const completion = {
        id: `oracle-${requests}`, object: 'chat.completion', created: Math.floor(Date.now() / 1000), model: message.model ?? 'oracle',
        choices: [{ index: 0, finish_reason: calls ? 'tool_calls' : 'stop', logprobs: null,
          message: { role: 'assistant', content: calls ? null : turn.say, refusal: null, ...(calls ? { tool_calls: calls } : {}) } }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      };
      if (message.stream) {
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        const delta = calls ? { role: 'assistant', tool_calls: calls.map((call, index) => ({ index, ...call })) } : { role: 'assistant', content: turn.say };
        response.write(`data: ${JSON.stringify({ ...completion, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: completion.choices[0].finish_reason }] })}\n\n`);
        response.end('data: [DONE]\n\n');
        return;
      }
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify(completion));
    } catch {
      if (!response.headersSent) response.writeHead(500, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: { message: 'The F7 stand-in model could not answer this request.' } }));
    }
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  return {
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    requests: () => requests,
    /** Every tool name FLUJO offered the model, for a failure message. */
    offered: () => [...offered],
    close: async () => { server.closeAllConnections?.(); await new Promise((resolve) => server.close(resolve)); },
  };
}

/** One result in the summary format (stats.mjs modelRow): group F7, its checks and what the run used. */
export function f7Result(item, score, run) {
  return {
    caseId: item.id, group: 'F7', repeat: run.repeat, status: run.error ? 'error' : score.status,
    ...(run.error ? { error: { message: run.error } } : {}),
    missingTools: score?.missingTools ?? [], forbiddenToolsCalled: score?.forbiddenToolsCalled ?? [],
    missing: score?.missing ?? [], violations: score?.violations ?? [],
    usage: run.usage, cost: run.cost, modelCalls: run.modelCalls ?? 0, durationMs: run.durationMs ?? 0,
    sentChars: { system: 0, tools: 0 },
    toolsCalled: [...new Set((run.observation?.toolCalls ?? []).map((call) => call.name))],
    ...(run.observation?.route ? { route: run.observation.route } : {}),
    ...(run.observation?.nudges ? { nudges: run.observation.nudges } : {}),
    ...(run.observation?.goal ? { goal: run.observation.goal } : {}),
    ...(run.observation?.stalled ? { stalled: true } : {}),
  };
}
