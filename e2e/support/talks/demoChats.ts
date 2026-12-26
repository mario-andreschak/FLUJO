import type { FlujoChatMessage } from '@/shared/types/chat';
import { finishedCards, waitingCards } from './cardDemos';
import { pause, type DemoChat, type DemoMessage, type DemoTeller } from './demoServer';

const MINUTE = 60_000;
const WORDS_A_SECOND = 200;

const sentences = [
  'I looked at the build first, because that is where most of the time goes.',
  'The key of the cache holds the time, so it never fits.',
  'Without the time in it the second run reuses everything that did not change.',
  'Two checks ran twice. One of them is enough.',
  'I measured it three times and took the middle value.',
  'Nothing else in the project reads this file.',
];

const doing: Array<[name: string, args: object]> = [
  ['filesystem__read_file', { path: 'src/app/page.tsx' }],
  ['bash__run', { command: 'npm test' }],
  ['filesystem__search', { path: 'src', content: 'cacheKey' }],
  ['Edit', { file_path: 'C:/work/shop/.github/workflows/build.yml' }],
  ['web_search', { query: 'github actions cache key' }],
  ['todo', { items: [] }],
];

function call(id: string, name: string, args: object) {
  return { id, type: 'function' as const, function: { name, arguments: JSON.stringify(args) } };
}

function talkOf(messages: DemoMessage[], more: Partial<DemoChat> = {}): DemoChat {
  return { total: messages.length, messageAt: index => messages[index], folder: 'C:/work/shop', ...more };
}

/** A question, two steps and an answer, again and again. */
function generated(turns: number, more: Partial<DemoChat> = {}): DemoChat {
  const end = Date.now() - 60 * MINUTE;
  return {
    total: turns * 4,
    folder: 'C:/work/shop',
    messageAt(index) {
      const turn = Math.floor(index / 4);
      const timestamp = end - (turns - turn) * 7 * MINUTE + (index % 4) * 20_000;
      const [name, args] = doing[turn % doing.length];
      switch (index % 4) {
        case 0: return { role: 'user', content: `Question ${turn + 1}: what takes so long here?`, timestamp };
        case 1: return { role: 'assistant', content: '', tool_calls: [call(`call-${turn}`, name, args)], timestamp };
        case 2: return { role: 'tool', tool_call_id: `call-${turn}`, content: 'done', timestamp };
        default: return {
          role: 'assistant',
          content: Array.from({ length: turn % 4 + 1 }, (_, at) => `${sentences[(turn + at) % 6]} ${sentences[(turn + at + 2) % 6]}`)
            .join('\n\n'),
          timestamp,
        };
      }
    },
    ...more,
  };
}

/** One question that so many steps are done for. */
function long(more: Partial<DemoChat> = {}, steps = 10_000, doingAt = (step: number) => doing[step % doing.length]): DemoChat {
  const begin = Date.now() - (steps + 60) * 1000;
  return {
    total: 1 + steps * 2,
    folder: 'C:/work/shop',
    messageAt(index) {
      const timestamp = begin + index * 500;
      const [name, args] = doingAt(Math.ceil(index / 2));
      if (index === 0) return { role: 'user', content: 'Go through all of the files.', timestamp };
      if (index > steps * 2) return { role: 'assistant', content: 'I went through all of them.', timestamp };
      return index % 2
        ? { role: 'assistant', content: '', tool_calls: [call(`call-${index}`, name, args)], timestamp }
        : { role: 'tool', tool_call_id: `call-${index - 1}`, content: 'done', timestamp };
    },
    ...more,
  };
}

async function doSteps(tell: DemoTeller, count: number, takes = 250, rests = 120): Promise<void> {
  for (let at = 0; at < count; at += 1) {
    const [name, args] = doing[at % doing.length];
    const id = `live-${tell.nextId()}`;
    tell.message({ role: 'assistant', content: '', tool_calls: [call(id, name, args)] });
    tell.event({ type: 'tool:call', toolCallId: id, name, args: JSON.stringify(args) });
    await pause(takes);
    tell.event({ type: 'tool:result', toolCallId: id, name });
    tell.message({ role: 'tool', tool_call_id: id, content: 'done' });
    await pause(rests);
  }
}

async function write(tell: DemoTeller, text: string): Promise<void> {
  const messageId = tell.nextId();
  const words = text.match(/\S+\s*/g) ?? [];
  const start = performance.now();
  for (let said = 0; said < words.length;) {
    await pause(15);
    const due = (performance.now() - start) / 1000 * WORDS_A_SECOND;
    for (; said < Math.min(due, words.length); said += 1) {
      tell.event({ type: 'model:delta', messageId, delta: words[said] });
    }
  }
  tell.message({ role: 'assistant', content: text });
}

/** The server has something to put in order before it says that the work is over. */
async function finish(tell: DemoTeller): Promise<void> {
  await pause(150);
  tell.event({ type: 'run:done', status: 'completed' });
}

const longAnswer = [
  '## What I found',
  ...sentences,
  '1. The cache never fits.\n2. Two checks run twice.\n3. The pictures are made again every time.',
  ...Array.from({ length: 30 }, (_, at) => `${sentences[at % 6]} ${sentences[(at + 1) % 6]} ${sentences[(at + 3) % 6]}`),
  Array.from({ length: 400 }, (_, at) => `- **Step** ${at + 1}`).join('\n'),
  ['|Part|Before|', '|---|---|', ...Array.from({ length: 400 }, (_, at) => `|Part ${at + 1}|${at + 40} s|`)].join('\n'),
  `\`\`\`ts\n${Array.from({ length: 160 }, (_, at) => `const part${at} = measure('part ${at}', { again: true });`).join('\n')}\n\`\`\``,
  'That is all of it.',
].join('\n\n');

const writesLongAnswer = async (tell: DemoTeller) => {
  tell.event({ type: 'run:start', flowId: 'demo' });
  await doSteps(tell, 4);
  await write(tell, longAnswer);
  await finish(tell);
};

const rich = [
  'Three things matter here, and `npm run build` shows them all:',
  '1. The **cache** never fits.\n2. Two checks run twice.\n   - the type check\n   - the lint check\n3. Pictures are made again every time.',
  '> The key holds the time of day.',
  '| Part | Before | After | What changed |\n| --- | --- | --- | --- |\n| Install | 2 min 10 s | 14 s | The key no longer holds the time |\n| Checks | 4 min | 1 min 50 s | They run side by side |',
  `\`\`\`yaml\n- uses: actions/cache@v5\n  with:\n    path: .next/cache\n    key: build-\${{ hashFiles('package-lock.json') }}-${'a-very-long-key-'.repeat(12)}\n\`\`\``,
  'مرحبا! هذا سطر يُقرأ من اليمين إلى اليسار، مع كلمة cache في وسطه.',
  'More about it stands in [the guide](https://example.com/cache).',
].join('\n\n');

function twoDays(): DemoChat {
  const now = Date.now();
  const yesterday = now - 24 * 60 * MINUTE;
  return talkOf([
    { role: 'user', content: 'Why does the build take 12 minutes?', timestamp: yesterday },
    { role: 'assistant', content: 'Most of the time goes into the cache key. I measured it twice.', timestamp: yesterday + 20_000 },
    { role: 'user', content: 'Then make both changes and check them.', timestamp: now - 9 * MINUTE },
    {
      role: 'assistant', content: 'I change the key first.', timestamp: now - 9 * MINUTE + 5_000,
      tool_calls: [call('a', ...doing[0]), call('b', ...doing[3])],
    },
    { role: 'tool', tool_call_id: 'a', content: 'done', timestamp: now - 9 * MINUTE + 6_000 },
    { role: 'tool', tool_call_id: 'b', content: '{"error":"The file is open elsewhere"}', timestamp: now - 9 * MINUTE + 7_000 },
    {
      role: 'assistant', content: 'Now the checks.', timestamp: now - 8 * MINUTE,
      tool_calls: [call('c', ...doing[1])],
      changedFiles: [{ path: '.github/workflows/build.yml', status: 'M' }, { path: 'package.json', status: 'M' }],
    },
    { role: 'tool', tool_call_id: 'c', content: 'done', timestamp: now - 5 * MINUTE },
    { role: 'assistant', content: 'Done. The build now takes 3 minutes and 50 seconds.', timestamp: now - 5 * MINUTE + 4_000 },
  ], {
    seen: 1,
    async goOn(tell) {
      tell.message({ role: 'user', content: 'And the pictures?' });
      tell.event({ type: 'run:start', flowId: 'demo' });
      await doSteps(tell, 9);
      await write(tell, 'The pictures are now made once. That saves another minute.');
      await finish(tell);
    },
  });
}

function withHelpers(): DemoChat {
  const at = Date.now() - 30 * MINUTE;
  const asks = (id: string, helper: string): DemoMessage[] => [
    { role: 'assistant', content: '', tool_calls: [call(id, `call_subflow_${helper}`, { prompt: 'Look' })], timestamp: at },
    {
      role: 'tool', tool_call_id: id, timestamp: at + 60_000,
      content: JSON.stringify({ success: true, lanes: [{ subflowName: helper, conversationId: `${helper}-chat` }] }),
    },
  ];
  const helperTalk = (chat: string, messages: DemoMessage[]) =>
    messages.map((message, index) => ({ ...message, id: `${chat}-${index}` }) as FlujoChatMessage);
  return talkOf([
    { role: 'user', content: 'Let somebody look at the cache.', timestamp: at },
    ...asks('first', 'researcher'),
    { role: 'assistant', content: 'The researcher found the wrong key.', timestamp: at + 70_000 },
    { role: 'user', content: 'Then let somebody write a test for it.', timestamp: at + 80_000 },
    { role: 'assistant', content: '', tool_calls: [call('third', 'call_subflow_writer', { prompt: 'Write' })], timestamp: at + 90_000 },
  ], {
    worksOn: 4,
    workingHelper: { id: 'lane', toolName: 'subflow', startedAt: at + 91_000, state: 'working', helperChat: 'writer-chat', helperName: 'writer' },
    helpers: {
      'writer-chat': helperTalk('writer-chat', [
        { role: 'user', content: 'Write', timestamp: at + 91_000 },
        { role: 'assistant', content: '', tool_calls: [call('writes', ...doing[1])], timestamp: at + 92_000 },
      ]),
      'researcher-chat': helperTalk('researcher-chat', [
        { role: 'user', content: 'Look', timestamp: at },
        { role: 'assistant', content: 'I ask the tester.', timestamp: at },
        ...asks('second', 'tester'),
        { role: 'assistant', content: 'The key is wrong.', timestamp: at + 60_000 },
      ]),
      'tester-chat': helperTalk('tester-chat', [
        { role: 'user', content: 'Look', timestamp: at },
        { role: 'assistant', content: '', tool_calls: [call('deep', ...doing[1])], timestamp: at },
        { role: 'tool', tool_call_id: 'deep', content: 'done', timestamp: at + 30_000 },
      ]),
    },
  });
}

function withPicture(): DemoChat {
  const at = Date.now() - 60 * MINUTE;
  const lines = Array.from({ length: 12 }, (_, index) => sentences[index % 6]).join('\n\n');
  return talkOf([
    { role: 'user', content: 'Show me a picture.', timestamp: at },
    {
      role: 'assistant', timestamp: at + MINUTE,
      content: [{ type: 'text', text: 'Here is the picture.' }, { type: 'image_url', image_url: { url: '/icons/app-192.png' } }],
    },
    { role: 'user', content: 'What does it show?', timestamp: at + 2 * MINUTE },
    { role: 'assistant', content: lines, timestamp: at + 3 * MINUTE },
    { role: 'user', content: 'And what else?', timestamp: at + 4 * MINUTE },
    { role: 'assistant', content: lines, timestamp: at + 5 * MINUTE },
  ]);
}

/** As Codex works: only commands. */
const commands = (steps: number) =>
  long({ total: 2 + 2 * steps }, steps, step => ['bash__run', { command: `npm test -- part-${step}` }]);

export const demoChats = {
  short: twoDays,
  pages: () => generated(5_000, {
    async goOn(tell) {
      tell.event({ type: 'run:start', flowId: 'demo' });
      for (let count = 1; count <= 20; count += 1) {
        tell.message({ role: 'assistant', content: `New answer ${count}. ${sentences[count % 6]}` });
        await pause(60);
      }
      await finish(tell);
    },
  }),
  huge: () => generated(25_000, { goOn: writesLongAnswer }),
  long: () => long({ total: 2 + 20_000 }),
  commands: () => commands(300),
  'many-commands': () => commands(10_000),
  work: () => long({
    worksOn: 0,
    async goOn(tell) {
      await doSteps(tell, 2_000, 0, 0);
      await write(tell, 'I went through all of them.');
      await finish(tell);
    },
  }),
  stream: () => generated(20, { goOn: writesLongAnswer }),
  rich: () => talkOf([
    { role: 'user', content: 'Show me everything\nin one answer.', timestamp: Date.now() - 2 * MINUTE },
    { role: 'assistant', content: rich, timestamp: Date.now() - MINUTE },
  ]),
  picture: withPicture,
  helpers: withHelpers,
  cards: finishedCards,
  'needs-you': waitingCards,
} satisfies Record<string, () => DemoChat>;

export type DemoName = keyof typeof demoChats;

