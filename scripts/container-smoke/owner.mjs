#!/usr/bin/env node
// What belongs to the person at this computer alone, asked for over HTTP: a chat and a meeting with an agent with memory,
// the page Machines and a backup of the agents. `scripts/smoke-container-image.mjs` asks from the computer Docker runs on,
// where all of it must work, and with this file inside a second container, where none of it may.
//
// Usage inside a container: node scripts/container-smoke/owner.mjs <address> <agent id> <headers as JSON>
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MODELS, RESULT_PREFIX } from './inside.mjs';

/** `fetch` does not send another Host than the one in the address. */
function ask(address, route, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const request = http.request(new URL(route, address), {
      method, timeout: 60_000, headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    }, async (response) => {
      try { resolve({ status: response.statusCode, text: Buffer.concat(await response.toArray()).toString('utf8') }); } catch (error) { reject(error); }
    });
    request.once('error', reject).once('timeout', () => request.destroy(new Error(`${method} ${route} did not answer.`)));
    request.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

export async function makeAgentWithMemory(address) {
  const post = async (route, body) => {
    const { status, text } = await ask(address, route, { method: 'POST', body });
    if (status >= 300) throw new Error(`POST ${route} answered ${status}: ${text.slice(0, 400)}`);
    return JSON.parse(text);
  };
  const role = await post('/v1/roles', { name: 'Smoke reader', prompt: 'You read books aloud.' });
  const { persona } = await post('/v1/personas', { name: 'Mia', mission: 'Reads books aloud.', roleVersionId: role.currentVersionId, idempotencyKey: `container-smoke-${randomUUID()}` });
  return persona.id;
}

/** The status of the answer to each thing only the person at this computer may do. */
export async function askAsOwner(address, agent, headers = {}) {
  const chat = randomUUID();
  const participants = [{ personaId: agent, name: 'Mia' }, { modelId: MODELS.openai, name: 'An AI' }];
  const asked = {
    chat: [`/v1/chat/conversations/${chat}/messages`, { method: 'POST', body: { clientId: randomUUID(), text: 'Hello Mia', when: 'now', setup: { answerer: { kind: 'memory', id: agent }, apps: [], level: 'ask' } } }],
    meeting: ['/v1/meetings', { method: 'POST', body: { title: 'Books', openingPrompt: 'Which book next?', participants } }],
    machines: ['/api/fleet', {}],
    backupOfAgents: ['/api/persona-recovery?workspace=default-workspace', { method: 'POST', headers: { 'x-persona-recovery-action': 'capture' }, body: {} }],
  };
  const answers = {};
  for (const [name, [route, options]] of Object.entries(asked)) {
    const { status, text } = await ask(address, route, { ...options, headers: { ...options.headers, ...headers } });
    answers[name] = status < 300 ? status : `${status} ${text.slice(0, 200)}`;
  }
  return answers;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [address, agent, headers] = process.argv.slice(2);
  askAsOwner(address, agent, JSON.parse(headers)).then(
    (answers) => { console.log(`${RESULT_PREFIX}${JSON.stringify({ ok: true, answers })}`); },
    (error) => { console.log(`${RESULT_PREFIX}${JSON.stringify({ ok: false, error: error.message })}`); process.exitCode = 1; },
  );
}
