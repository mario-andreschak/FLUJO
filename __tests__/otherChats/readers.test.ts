/** @jest-environment node */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { zstdCompressSync } from 'node:zlib';
import { readClaudeCodeChat } from '@/backend/services/otherChats/claudeCode';
import { readCodexChat } from '@/backend/services/otherChats/codex';
import { startReading, UnknownFormatError } from '@/backend/services/otherChats/types';
import { linesOf, partsOf } from './look';

const samples = path.join(__dirname, 'samples');
let folder: string;
beforeEach(async () => { folder = await fs.mkdtemp(path.join(os.tmpdir(), 'other-chats-')); });
afterEach(() => fs.rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

async function chatFile(file: string) {
  const { size, mtimeMs } = await fs.stat(file);
  return { file, bytes: size, changedAt: mtimeMs };
}

async function sample(pattern: RegExp) {
  const files = await fs.readdir(samples, { recursive: true });
  return chatFile(path.join(samples, files.find(name => pattern.test(name.replaceAll('\\', '/')))!));
}

type Line = Record<string, unknown> | string;
const asText = (lines: readonly Line[]) => lines.map(line => typeof line === 'string' ? line : JSON.stringify(line)).join('\n') + '\n';

async function written(name: string, lines: readonly Line[] | Buffer) {
  const file = path.join(folder, name);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, Buffer.isBuffer(lines) ? lines : asText(lines));
  return chatFile(file);
}

const TIME = '2025-06-01T10:00:00.000Z';
const claudeLine = (uuid: string, parentUuid: string | null, type: 'user' | 'assistant', content: unknown, more: object = {}) => ({
  uuid, parentUuid, type, timestamp: TIME, sessionId: 's', cwd: '/work/shop', version: '1.0.3', isSidechain: false,
  message: { role: type, content, ...(type === 'assistant' ? { id: `msg_${uuid}`, model: 'claude-sonnet-4' } : {}) }, ...more,
});
const use = (id: string, name = 'Bash') => ({ type: 'tool_use', id, name, input: { command: 'ls' } });
const result = (id: string, content: unknown, more: object = {}) => ({ type: 'tool_result', tool_use_id: id, content, ...more });

describe('Claude Code', () => {
  it('reads a chat of today with files, steps, a picture, a helper, a summary, a way the person left and a step without an end', async () => {
    const chat = await readClaudeCodeChat(await sample(/claude-code-.*\/a1[^/]*\.jsonl$/));
    expect(chat).toMatchObject({ app: 'claude-code', session: 'a1111111-1111-4111-8111-111111111111', title: 'Read the notes of the shop @notes.txt', folder: '/home/somebody/shop' });
    const parts = await partsOf(chat!);
    expect(linesOf(parts)).toEqual([
      'person: Read the notes of the shop @notes.txt <notes.txt>',
      'ai: I look at the notes. [Read]',
      'step: 1 Tea, cups 2',
      'ai: Done. 1 result came back.',
      'person: Count both',
      'ai: [Bash] [Bash]',
      expect.stringMatching(/^step: (one|two)$/),
      expect.stringMatching(/^step: (one|two)$/),
      'ai: Done. 2 results came back.',
      'person: Which colour is this? <image/png>',
      'ai: The picture is one colour.',
      'person: Ask a helper about the shop',
      'ai: [Agent]',
      expect.stringMatching(/^step: Async agent launched/),
      'ai: Done. 1 result came back.',
      'helper: The shop has tea and cups.',
      expect.stringMatching(/^ai: You said/),
      'summary: The person wants a page for the shop. notes.txt was read.',
      'person: Go on with the page',
      expect.stringMatching(/^ai: You said/),
      'person: This way is right',
      'ai: You said: This way is right',
      'person: Wait long',
      'ai: I wait. [Bash]', 'step: This step had no result when the chat was brought in.',
    ]);
    expect(parts.find(({ by }) => by === 'ai')).toMatchObject({ ai: 'claude-sonnet-4-5' });
    const helpers = await chat!.helpers!();
    expect(helpers.map(({ title }) => title)).toEqual(['Look at the shop']);
    expect(parts.find(({ by }) => by === 'helper')).toMatchObject({ helper: helpers[0].session });
    expect(linesOf(await partsOf(helpers[0]))).toEqual(['person: HELPER: what is in the shop?', 'ai: The shop has tea and cups.']);
  });

  it('reads a chat of an older version with its name, commands and a helper in the chat itself, and passes over damaged and unknown lines', async () => {
    const chat = await readClaudeCodeChat(await written('p/old.jsonl', [
      { type: 'summary', summary: 'A page for the shop', leafUuid: 'x' },
      claudeLine('1', null, 'user', '<command-name>/init</command-name><command-message>init</command-message><command-args>quick</command-args>'),
      claudeLine('2', '1', 'assistant', [{ type: 'text', text: 'Hello' }, use('t1', 'Task')]),
      '{"uuid": "broken',
      { type: 'something-new', data: 1 },
      claudeLine('h1', null, 'user', 'Look around', { isSidechain: true }),
      claudeLine('h2', 'h1', 'assistant', [{ type: 'text', text: 'Looked' }], { isSidechain: true }),
      claudeLine('3', '2', 'user', [result('t1', [{ type: 'text', text: 'Found it' }], { is_error: true })]),
      claudeLine('4', '3', 'user', [{ type: 'text', text: '[Request interrupted by user]' }]),
      claudeLine('5', '4', 'user', '<system-reminder>secret</system-reminder>Thanks'),
    ]));
    expect(chat).toMatchObject({ title: 'A page for the shop', folder: '/work/shop', version: '1.0.3', at: Date.parse(TIME) });
    const reading = startReading();
    const parts = await partsOf(chat!, reading);
    expect(linesOf(parts)).toEqual(['person: /init quick', 'ai: Hello [Task]', 'step: Found it', 'person: Thanks']);
    expect(parts[2]).toMatchObject({ failed: true });
    expect(reading).toMatchObject({ damaged: 1, unknown: 1 });
    const [helper] = await chat!.helpers!();
    expect(linesOf(await partsOf(helper))).toEqual(['person: Look around', 'ai: Looked']);
  });

  it('keeps every word another agent wrote, and takes off only what the program puts around it', async () => {
    const words = 'Return Promise<string> for <PR>, only when a < 3 and b > 2.\n<summary>Tea</summary> and <result>cups</result>';
    const chat = await readClaudeCodeChat(await written('p/agents.jsonl', [
      claudeLine('1', null, 'user', 'Begin'),
      claudeLine('2', '1', 'user', `Another Claude session sent a message:\n<cross-session-message from="s1" from-name="shop">\n${words}\n</cross-session-message>`, { origin: { kind: 'peer' } }),
      claudeLine('3', '2', 'user', `<agent-message from="a2">${words}</agent-message>`, { origin: { kind: 'peer' } }),
      claudeLine('4', '3', 'user', words, { origin: { kind: 'coordinator' } }),
    ]));
    expect((await partsOf(chat!)).filter(({ by }) => by === 'helper').map(({ text }) => text)).toEqual([
      `Another Claude session sent a message:\n\n${words}`, words, words,
    ]);
  });

  it('takes the last of several ways, and keeps steps that ran at the same time together', async () => {
    const two = (uuid: string, parent: string, content: unknown) => {
      const line = claudeLine(uuid, parent, 'assistant', content);
      return { ...line, message: { ...line.message, id: 'msg_same' } };
    };
    const chat = await readClaudeCodeChat(await written('p/ways.jsonl', [
      claudeLine('1', null, 'user', 'Begin'),
      claudeLine('w', '1', 'assistant', [{ type: 'text', text: 'Wrong way' }]),
      two('a', '1', [use('t1')]),
      two('b', 'a', [use('t2')]),
      claudeLine('ra', 'a', 'user', [result('t1', 'first')]),
      two('c', 'b', [use('t3')]),
      claudeLine('rb', 'b', 'user', [result('t2', 'second')]),
      claudeLine('rc', 'c', 'user', [result('t3', 'third')]),
      claudeLine('z', 'rc', 'assistant', [{ type: 'text', text: 'Ready' }]),
    ]));
    expect(linesOf(await partsOf(chat!))).toEqual([
      'person: Begin', 'ai: [Bash] [Bash]', 'step: first', 'step: second', 'ai: [Bash]', 'step: third', 'ai: Ready',
    ]);
  });

  it('is no chat without words of a person, and says so when it cannot read the format', async () => {
    expect(await readClaudeCodeChat(await written('p/empty.jsonl', Buffer.alloc(0)))).toBeUndefined();
    expect(await readClaudeCodeChat(await written('p/none.jsonl', [claudeLine('1', null, 'user', 'x', { isMeta: true })]))).toBeUndefined();
    await expect(readClaudeCodeChat(await written('p/new.jsonl', [{ kind: 'turn', version: '9.0.0', body: 'x' }]))).rejects.toMatchObject({
      constructor: UnknownFormatError, app: 'claude-code', version: '9.0.0',
    });
  });
});

const ROLLOUT = 'rollout-2025-06-01T10-00-00-0197a000-0000-7000-8000-000000000001.jsonl';
const codexLine = (type: string, payload: object) => ({ timestamp: TIME, type, payload });
const codexHead = codexLine('session_meta', { id: '0197a000-0000-7000-8000-000000000001', cwd: '/work/shop', cli_version: '0.40.0', originator: 'codex_cli_rs' });
const codexSaid = (role: string, text: string) => codexLine('response_item', { type: 'message', role, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }] });

describe('Codex', () => {
  it('reads a chat of today with steps, a picture, a helper, a summary and a step without an end', async () => {
    const files = (await fs.readdir(samples, { recursive: true })).filter(name => name.includes('rollout-')).sort();
    const chats = await Promise.all(files.map(async name => (await readCodexChat(await chatFile(path.join(samples, name))))!));
    const chat = chats.find(({ isHelper }) => !isHelper)!;
    const helper = chats.find(({ isHelper }) => isHelper)!;
    expect(chat).toMatchObject({ app: 'codex', title: 'Read the notes of the shop', folder: '/home/somebody/workspace' });
    expect(helper.parent).toBe(chat.session);
    expect(linesOf(await partsOf(helper))).toEqual(['person: HELPER: what is in the shop?', 'ai: The shop has tea and cups.']);
    const parts = await partsOf(chat);
    expect(linesOf(parts)).toEqual([
      'person: Read the notes of the shop',
      'ai: [exec_command]',
      expect.stringMatching(/^step: /),
      'ai: Done. The result came back.',
      'person: Which colour is this? <red.png>',
      'ai: The picture is one colour.',
      'person: Ask a helper about the shop',
      'ai: [multi_agent_v1__spawn_agent]',
      expect.stringMatching(/^step: /),
      'ai: [multi_agent_v1__wait_agent]',
      expect.stringMatching(/^step: /),
      expect.stringMatching(/^ai: /),
      'summary: The person wants a page for the shop. notes.txt was read.',
      'person: This is a long talk',
      'ai: You said: This is a long talk',
      'person: Wait long',
      'ai: [exec_command]', 'step: This step had no result when the chat was brought in.',
    ]);
    expect(parts[2].text).toContain('Tea, cups');
    expect(parts[1]).toMatchObject({ ai: 'flujo-fixture-model' });
  });

  it('leaves out what the person took back, what Codex wrote itself, and lines it does not know', async () => {
    const chat = await readCodexChat(await written(ROLLOUT, [
      codexHead,
      codexSaid('user', '<environment_context>cwd</environment_context>'),
      codexSaid('user', 'Keep this'), codexSaid('assistant', 'Kept'),
      codexSaid('user', 'Take this back'), codexSaid('assistant', 'Gone'),
      codexLine('event_msg', { type: 'thread_rolled_back', num_turns: 1 }),
      codexLine('new_kind', {}),
      'damaged',
      codexLine('response_item', { type: 'function_call', name: 'shell', arguments: '{}', call_id: 'c1' }),
      codexSaid('user', 'Hurry up'),
      codexLine('response_item', { type: 'function_call_output', call_id: 'c1', output: 'late' }),
    ]));
    const reading = startReading();
    expect(linesOf(await partsOf(chat!, reading))).toEqual([
      'person: Keep this', 'ai: Kept [shell]', 'step: late', 'person: Hurry up',
    ]);
    expect(reading).toMatchObject({ damaged: 1, unknown: 1 });
  });

  it('takes only the words of the person from what an editor sends', async () => {
    const chat = await readCodexChat(await written(ROLLOUT, [
      codexHead, codexSaid('user', '# Context from my IDE setup:\n\n## Active file: src/shop.ts\n\n## My request for Codex:\nMake the tea page green\n'),
    ]));
    expect(chat?.title).toBe('Make the tea page green');
    expect(linesOf(await partsOf(chat!))).toEqual(['person: Make the tea page green']);
  });

  it('reads the first format and packed chats', async () => {
    const lines = [
      { id: '0197a000-0000-7000-8000-000000000001', timestamp: TIME, instructions: null },
      { record_type: 'state' },
      { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Hello' }] },
      { type: 'local_shell_call', call_id: 'c', action: { type: 'exec', command: ['ls'] } },
      { type: 'function_call_output', call_id: 'c', output: '{"output":"notes.txt"}' },
      { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'One file' }] },
    ];
    const expected = ['person: Hello', 'ai: [local_shell]', 'step: {"output":"notes.txt"}', 'ai: One file'];
    expect(linesOf(await partsOf((await readCodexChat(await written(ROLLOUT, lines)))!))).toEqual(expected);
    const packed = await written(`${ROLLOUT}.zst`, zstdCompressSync(Buffer.from(asText(lines))));
    expect(linesOf(await partsOf((await readCodexChat(packed))!))).toEqual(expected);
  });

  it('is no chat without words of a person, and says so when it cannot read the format', async () => {
    expect(await readCodexChat(await written(ROLLOUT, Buffer.alloc(0)))).toBeUndefined();
    expect(await readCodexChat(await written(ROLLOUT, [codexHead, codexSaid('assistant', 'x')]))).toBeUndefined();
    await expect(readCodexChat(await written(ROLLOUT, [{ kind: 'turn' }]))).rejects.toThrow(UnknownFormatError);
  });
});
