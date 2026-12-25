// Records what Claude Code and Codex themselves write about a chat, for the tests of "Bring in your chats".
//
// It runs the programs that come with FLUJO in homes of their own against the local stand-ins of their AIs, so no
// account, key or internet is needed and nothing of the person at this computer is read or written.
// Run it after an update of either program: `npm run record:other-chats`.
import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startAnthropicStandIn, textOf } from './anthropic-stand-in.mjs';
import { bundledCodex, prepareStandInHome, startStandInModel } from './codex-stand-in.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const samples = path.join(repo, '__tests__', 'otherChats', 'samples');
const PICTURE = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

function run(command, args, { env, cwd, input, stopWhen }) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env, cwd, stdio: ['pipe', 'pipe', 'pipe'] });
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output += chunk; });
    child.on('error', reject);
    child.on('close', code => resolve({ code, output }));
    child.stdin.end(input);
    void stopWhen?.().then(() => child.kill('SIGKILL'));
  });
}

async function filesBelow(folder) {
  const entries = await fs.readdir(folder, { recursive: true, withFileTypes: true });
  return entries.filter(entry => entry.isFile()).map(entry => path.join(entry.parentPath, entry.name));
}

/** Copies the chats without what the programs tell their AI, and with a home that is the same every time. */
async function keep(from, to, wanted, { homes, without }) {
  await fs.rm(to, { recursive: true, force: true });
  const steady = text => homes.reduce((words, [is, shown]) => words.replaceAll(is, shown), text);
  for (const file of (await filesBelow(from)).filter(wanted)) {
    const target = path.join(to, steady(path.relative(from, file)));
    const lines = (await fs.readFile(file, 'utf8')).split('\n').filter(Boolean).flatMap(line => without(JSON.parse(line)) ?? []);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, steady(lines.map(line => `${JSON.stringify(line)}\n`).join('')));
  }
}

const OF_THE_PROGRAM = new Set(['prompt_snapshot', 'skill_listing', 'agent_listing_delta', 'deferred_tools_delta', 'mcp_instructions_delta']);

function withoutClaudesWords(line) {
  if (line.type?.startsWith('api-request')) return undefined;
  if (line.type !== 'attachment' || !OF_THE_PROGRAM.has(line.attachment.type)) return line;
  const { rendered: _rendered, ...rest } = line;
  return { ...rest, attachment: { type: line.attachment.type } };
}

function withoutCodexsWords(line) {
  const { type, payload } = line;
  if (type === 'world_state') return undefined;
  if (type === 'session_meta') {
    const { base_instructions: _instructions, dynamic_tools: _tools, ...rest } = payload;
    return { ...line, payload: rest };
  }
  if (payload?.role !== 'developer') return line;
  return { ...line, payload: { ...payload, content: [{ type: 'input_text', text: '<permissions instructions>' }] } };
}

const blocksOf = content => typeof content === 'string' ? [{ type: 'text', text: content }] : content ?? [];

function claudeReply({ body }) {
  const last = body.messages.findLast(message => message.role === 'user');
  const said = textOf(last.content).replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();
  const results = blocksOf(last.content).filter(block => block.type === 'tool_result');
  const use = (name, input) => ({ type: 'tool_use', name, input });
  const say = text => ({ blocks: [{ type: 'text', text }] });
  if (/CRITICAL: Respond with TEXT ONLY/.test(said)) return say('<summary>The person wants a page for the shop. notes.txt was read.</summary>');
  if (results.length) return say(`Done. ${results.length} result${results.length > 1 ? 's' : ''} came back.`);
  if (said.includes('Read the notes')) return { blocks: [{ type: 'thinking', thinking: 'Look first.' }, { type: 'text', text: 'I look at the notes.' }, use('Read', { file_path: path.join(body.cwd ?? '', 'notes.txt') })] };
  if (said.includes('Count both')) return { blocks: [use('Bash', { command: 'echo one', description: 'Say one' }), use('Bash', { command: 'echo two', description: 'Say two' })] };
  if (said.includes('Ask a helper')) return { blocks: [use('Agent', { description: 'Look at the shop', prompt: 'HELPER: what is in the shop?', subagent_type: 'general-purpose' })] };
  if (said.includes('HELPER')) return say('The shop has tea and cups.');
  if (said.includes('Wait long')) return { blocks: [{ type: 'text', text: 'I wait.' }, use('Bash', { command: 'tail -f /dev/null', description: 'Wait' })] };
  if (said.includes('colour')) return say('The picture is one colour.');
  return say(`You said: ${said.split('\n')[0]}`);
}

async function recordClaude() {
  const local = createRequire(path.join(repo, 'package.json'));
  const sdk = path.dirname(local.resolve('@anthropic-ai/claude-agent-sdk'));
  const { claudeCodeVersion } = JSON.parse(await fs.readFile(path.join(sdk, 'package.json'), 'utf8'));
  const name = process.platform === 'win32' ? 'claude.exe' : 'claude';
  const executable = path.join(path.dirname(sdk), `claude-agent-sdk-${process.platform}-${process.arch}`, name);
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'other-chats-claude-'));
  const folder = path.join(home, 'shop');
  await fs.mkdir(folder);
  await fs.writeFile(path.join(folder, 'notes.txt'), 'Tea, cups\n');
  const isWaiting = { now: () => undefined };
  const waiting = new Promise(resolve => { isWaiting.now = resolve; });
  const standIn = await startAnthropicStandIn({ reply: request => {
    request.body.cwd = folder;
    const reply = claudeReply(request);
    if (reply.blocks.some(block => block.input?.command === 'tail -f /dev/null')) setTimeout(isWaiting.now, 4_000);
    return reply;
  } });
  const env = {
    PATH: process.env.PATH, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: path.join(home, '.claude'), TMPDIR: home,
    ANTHROPIC_BASE_URL: standIn.baseUrl, ANTHROPIC_API_KEY: 'sk-ant-api03-stand-in', DISABLE_AUTOUPDATER: '1', DISABLE_TELEMETRY: '1',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  };
  const session = 'a1111111-1111-4111-8111-111111111111';
  const ask = async (input, { resume = session, more = [], stopWhen } = {}) => {
    const which = resume === undefined ? [] : isBegun ? ['--resume', resume] : ['--session-id', resume];
    isBegun = true;
    const answer = await run(executable, ['-p', '--model', 'claude-sonnet-4-5', '--permission-mode', 'bypassPermissions', ...which, ...more], { env, cwd: folder, input, stopWhen });
    if (answer.code !== 0 && !stopWhen) throw new Error(`Claude Code ended with ${answer.code}: ${answer.output.slice(-2000)}`);
    return answer.output;
  };
  let isBegun = false;
  try {
    await ask('Read the notes of the shop @notes.txt');
    await ask('Count both');
    const withPicture = { type: 'user', message: { role: 'user', content: [
      { type: 'text', text: 'Which colour is this?' },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PICTURE } },
    ] } };
    await ask(`${JSON.stringify(withPicture)}\n`, { more: ['--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'] });
    await ask('Ask a helper about the shop');
    await ask('/compact');
    await ask('Go on with the page');
    const file = (await filesBelow(path.join(home, '.claude', 'projects'))).find(one => one.endsWith(`${session}.jsonl`));
    await ask('This way is wrong');
    const lines = (await fs.readFile(file, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    const wrong = lines.findIndex(line => line.message?.content === 'This way is wrong' || JSON.stringify(line.message ?? '').includes('This way is wrong'));
    const before = lines.slice(0, wrong).findLast(line => line.type === 'assistant');
    await ask('This way is right', before ? { more: ['--resume-session-at', before.uuid] } : {});
    await ask('Wait long', { stopWhen: () => waiting });
    await keep(path.join(home, '.claude', 'projects'), path.join(samples, `claude-code-${claudeCodeVersion}`), one => one.endsWith('.jsonl') || one.endsWith('.json'),
      { homes: [[home, '/home/somebody'], [home.replaceAll(/[^A-Za-z0-9]/g, '-'), '-home-somebody']], without: withoutClaudesWords });
  } finally {
    await standIn.close();
    await fs.rm(home, { recursive: true, force: true });
  }
  return claudeCodeVersion;
}

function codexReply(body) {
  const { input } = body;
  const last = input.at(-1);
  const said = input.findLast(item => item.role === 'user')?.content?.map(part => part.text ?? '').join('\n') ?? '';
  const names = (body.tools ?? []).flatMap(tool => tool.tools?.map(inner => inner.name) ?? [tool.name]);
  const shell = names.find(name => /^(exec_command|shell_command|shell)$/.test(name));
  const call = command => ({ toolCall: { name: shell, arguments: shell === 'exec_command' ? { cmd: command } : { command: shell === 'shell' ? ['bash', '-lc', command] : command } } });
  if (/CONTEXT CHECKPOINT|summar(y|ize)/i.test(said)) return { text: 'The person wants a page for the shop. notes.txt was read.' };
  const helper = /"agent_id":"([^"]+)"/.exec(last?.output)?.[1];
  if (helper) return { toolCall: { namespace: 'multi_agent_v1', name: 'wait_agent', arguments: { targets: [helper] } } };
  if (/output$/.test(last?.type ?? '')) return { text: 'Done. The result came back.' };
  if (said.includes('Read the notes') && shell) return call('cat notes.txt');
  if (said.includes('Wait long') && shell) return call('sleep 600');
  if (said.includes('colour')) return { text: 'The picture is one colour.' };
  if (said.includes('HELPER')) return { text: 'The shop has tea and cups.' };
  if (said.includes('Ask a helper')) return { toolCall: { namespace: 'multi_agent_v1', name: 'spawn_agent', arguments: { message: 'HELPER: what is in the shop?' } } };
  return { text: `You said: ${said.split('\n').at(-1)}` };
}

async function recordCodex() {
  const { executable, cliVersion } = bundledCodex();
  const isWaiting = { now: () => undefined };
  const waiting = new Promise(resolve => { isWaiting.now = resolve; });
  const standIn = await startStandInModel({ reply: body => {
    const reply = codexReply(body);
    if (JSON.stringify(reply).includes('sleep 600')) setTimeout(isWaiting.now, 4_000);
    return reply;
  } });
  const { home, codexHome, workspace, env, remove } = await prepareStandInHome(standIn.port);
  await fs.writeFile(path.join(workspace, 'notes.txt'), 'Tea, cups\n');
  await fs.writeFile(path.join(home, 'red.png'), Buffer.from(PICTURE, 'base64'));
  const ask = async (words, more = [], stopWhen = undefined) => {
    const options = ['--skip-git-repo-check', '--dangerously-bypass-approvals-and-sandbox'];
    const args = isBegun ? ['exec', 'resume', ...options, ...more, '--last', words] : ['exec', ...options, ...more, words];
    isBegun = true;
    const { code, output } = await run(executable, args, { env, cwd: workspace, input: '', stopWhen });
    if (code !== 0 && !stopWhen) throw new Error(`Codex ended with ${code}: ${output.slice(-2000)}`);
  };
  let isBegun = false;
  try {
    await ask('Read the notes of the shop');
    await ask('Which colour is this?', ['-i', path.join(home, 'red.png')]);
    await ask('Ask a helper about the shop');
    await ask('This is a long talk', ['-c', 'model_auto_compact_token_limit=200']);
    await ask('Wait long', [], () => waiting);
    await keep(codexHome, path.join(samples, `codex-${cliVersion}`), one => /rollout-.*\.jsonl|session_index\.jsonl/.test(path.basename(one)),
      { homes: [[home, '/home/somebody']], without: withoutCodexsWords });
  } finally {
    await standIn.close();
    await remove();
  }
  return cliVersion;
}

const [only] = process.argv.slice(2);
if (only !== 'codex') console.log(`Claude Code ${await recordClaude()}`);
if (only !== 'claude') console.log(`Codex ${await recordCodex()}`);
process.exit(0);
