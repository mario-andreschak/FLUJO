// A free, local stand-in "brain" for an Ultrateam (#1706 step 5), plugged into the journey stub model.
// It plays the chat's agent and every member: the chat proposes a team with team_start; the lead splits
// the job into two parts; the builders message each other, tick off their checklists and hand in; the
// reviewer sends part two back once (it has no title) and accepts the fixed version; part one has a test that
// FLUJO runs after the review, and its first hand-in fails it; the lead puts the parts together; the chat writes the final answer. Nothing here is AI: never count it as proof of quality.
// With `program`, part two has a test of its own that needs that program, and the program is deleted before the test is
// due: the lead hears that the test cannot start and gives the part another one.
import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';

export const TEAM = {
  lead: 'boss',
  builders: ['ana', 'ben'],
  reviewer: 'rita',
};
export const PARTS = [
  { taskId: 'part-1', builder: 'ana', file: 'part-1.md', title: '# Why bread rises', body: 'Yeast eats sugar and breathes out gas. The gas makes bubbles. The bubbles make the dough rise.' },
  { taskId: 'part-2', builder: 'ben', file: 'part-2.md', title: '# How to knead', body: 'Push the dough away with your palm. Fold it back. Turn it and do it again for ten minutes.' },
];
const GOAL = 'goal';
/** Part one's own test: the gas must be mentioned, and the first hand-in forgets it. */
export const TEST_FILE = 'part-1.test.mjs';
const TEST_SOURCE = [
  "import test from 'node:test';",
  "import assert from 'node:assert/strict';",
  "import { readFileSync } from 'node:fs';",
  "test('part one explains the gas', () => assert.match(readFileSync('part-1.md', 'utf8'), /gas/));",
  '',
].join('\n');
const TEST_GATE = { id: 'gas', command: '$node', args: ['--test', '--test-reporter=tap', TEST_FILE], adapter: 'node-tap', scope: 'development', timeoutMs: 60_000 };
const TEST_WITH_PROGRAM = { id: 'title', args: ['part-2.md'], adapter: 'exit-code', scope: 'development', timeoutMs: 60_000 };
export const NEW_TEST_REASON = 'The first test cannot start on this computer.';
/** Part two's test after the change, which starts here. */
export const NEW_TEST = { ...TEST_WITH_PROGRAM, command: '$node', args: ['-e', "process.exit(require('fs').readFileSync('part-2.md','utf8').startsWith('# ')?0:1)"] };
export const QUESTION = 'Hi ben, I am writing part one, why bread rises. Which part are you writing?';
export const ANSWER = 'Part two, how to knead. Thanks, ana!';
export const FINAL_PREFIX = 'The team finished the guide:';

function text(content) {
  // FLUJO notes when a message arrived ("[FLUJO] Sent …"); a person's words end before that note.
  const plain = (value) => value.replace(/\s*\[FLUJO\] Sent [^\n]*(?:\n\[FLUJO\] Working folder: [^\n]*)?$/, '');
  if (typeof content === 'string') return plain(content);
  if (Array.isArray(content)) return plain(content.map((part) => (typeof part === 'string' ? part : part?.text ?? '')).join(''));
  return content == null ? '' : JSON.stringify(content);
}

function parse(content) {
  const raw = text(content);
  if (raw.startsWith('Error:')) return { error: raw };
  try { return JSON.parse(raw); } catch { return { raw }; }
}

const call = (tools, suffix, args = {}) => {
  const tool = tools.find((candidate) => candidate.name === suffix || candidate.name.endsWith(`_${suffix}`) || candidate.name.endsWith(suffix));
  return tool ? {
    role: 'assistant',
    content: null,
    tool_calls: [{ id: `call_${randomUUID().replaceAll('-', '')}`, type: 'function', function: { name: tool.name, arguments: JSON.stringify(args) } }],
  } : { role: 'assistant', content: `I do not have the tool ${suffix}.` };
};
const say = (content) => ({ role: 'assistant', content });

/** The lines of this turn: everything after the last user message, as [tool name, parsed result] pairs. */
function turnOf(messages) {
  const lastUser = messages.map((message, index) => ({ message, index })).filter(({ message }) => message.role === 'user').at(-1);
  const since = lastUser ? messages.slice(lastUser.index + 1) : [];
  const names = new Map();
  for (const message of since) for (const toolCall of message.tool_calls ?? []) names.set(toolCall.id, toolCall.function?.name ?? '');
  const results = since.filter((message) => message.role === 'tool').map((message) => ({ name: names.get(message.tool_call_id) ?? '', value: parse(message.content) }));
  return { userText: lastUser ? text(lastUser.message.content) : '', results };
}

function chatPlan(tools, userText, results) {
  if (/^\s*\/ultrateam\b/i.test(userText)) {
    if (!results.length) {
      return call(tools, 'team_start', {
        goal: userText.replace(/^\s*\/ultrateam\s*/i, ''),
        members: [
          { name: TEAM.lead, role: 'lead', instructions: 'Split the guide into two parts, one per builder, then put them together.' },
          { name: 'ana', role: 'builder', instructions: 'Write part one.' },
          { name: 'ben', role: 'builder', instructions: 'Write part two.' },
          { name: TEAM.reviewer, role: 'reviewer', instructions: 'Every part needs a title.' },
        ],
        checklist: ['Part one', 'Part two'],
      });
    }
    return say('The team is at work. I will write the final answer when its lead hands in the accepted guide.');
  }
  if (userText.startsWith('[Agent result from')) {
    const answer = userText.split('\n').slice(1).join('\n').replace(/Write the final answer for the person from this\.[^\n]*\s*$/, '').trim();
    return say(`${FINAL_PREFIX}\n\n${answer}`);
  }
  if (userText.startsWith('[Agent message from')) return say('Thank you, noted.');
  return say('Hello from the team stand-in.');
}

const nextOf = (results) => results.find((result) => result.name.endsWith('factory_workflow') && Array.isArray(result.value?.actions))?.value;

function memberPlan(tools, name, results, program) {
  if (!results.length) return call(tools, 'factory_workflow', { action: 'next' });
  const next = nextOf(results) ?? { actions: [] };
  const done = (suffix) => results.filter((result) => result.name.endsWith(suffix));
  const actions = next.actions ?? [];
  // A task the person adds is left alone, so that it can be changed on the Board in peace.
  const work = actions.find((item) => item.taskId === GOAL || PARTS.some(({ taskId }) => taskId === item.taskId));
  const unread = (next.unreadMessages ?? 0) > 0 || actions.some((item) => item.action === 'read_messages');
  // Mail first: read it, and answer a question.
  if (unread && !done('factory_inbox').length) return call(tools, 'factory_inbox', {});
  const inbox = done('factory_inbox')[0]?.value?.messages ?? [];
  const question = inbox.find((message) => message.kind === 'question' && message.from === 'ana');
  if (name === 'ben' && question && !done('factory_message').length) {
    return call(tools, 'factory_message', { replyTo: question.messageId, text: ANSWER, kind: 'answer' });
  }
  const stuck = inbox.find((message) => name === TEAM.lead && /cannot start/.test(message.text));
  if (stuck && !done('factory_change_task').length) {
    return call(tools, 'factory_change_task', { taskId: stuck.taskId, gates: [NEW_TEST], reason: NEW_TEST_REASON });
  }
  if (!work) return say(unread ? 'Read my messages.' : 'Nothing for me right now.');

  if (name === TEAM.lead) {
    if (work.action === 'claim') {
      if (!done('factory_workflow').some((result) => result.value?.taskId === work.taskId && result.value?.status === 'running')
        && done('factory_workflow').length < 2) return call(tools, 'factory_workflow', { action: 'claim', taskId: work.taskId });
      for (const part of PARTS) {
        if (!done('factory_assign').some((result) => result.value?.taskId === part.taskId)) {
          return call(tools, 'factory_assign', {
            taskId: part.taskId, assignee: part.builder, parentTask: work.taskId,
            problem: `Write ${part.taskId === 'part-1' ? 'part one: why bread rises' : 'part two: how to knead'}.`,
            acceptance: 'A short part with a title.',
            ...(part.taskId === 'part-1' || program ? { gates: [part.taskId === 'part-1' ? TEST_GATE : { ...TEST_WITH_PROGRAM, command: program }], verificationPolicy: { mode: 'objective' } } : { verificationPolicy: { mode: 'review-only', reason: 'The reviewer reads it.' } }),
            checklist: ['A title', 'Three short sentences'],
          });
        }
      }
      return say('I split the guide into two parts. Waiting for my team.');
    }
    if (work.action === 'integrate') {
      if (!done('factory_workflow').some((result) => Array.isArray(result.value?.tasks))) return call(tools, 'factory_workflow', { action: 'list' });
      const tasks = done('factory_workflow').find((result) => Array.isArray(result.value?.tasks)).value.tasks;
      const reads = done('factory_candidate_files');
      for (const part of PARTS) {
        const child = tasks.find((task) => task.taskId === part.taskId);
        if (reads.length < PARTS.indexOf(part) + 1) return call(tools, 'factory_candidate_files', { candidateId: child.candidate.id, path: part.file });
      }
      if (!done('factory_task_progress').length) {
        return call(tools, 'factory_task_progress', { taskId: work.taskId, items: [{ content: 'Part one', status: 'done' }, { content: 'Part two', status: 'done' }] });
      }
      if (!done('factory_submit_workspace').length) {
        const guide = reads.map((read) => read.value?.text ?? '').join('\n');
        return call(tools, 'factory_submit_workspace', { taskId: work.taskId, submissionId: `${work.taskId}-v1`, summary: 'A two-part guide for new bakers.', files: [{ path: 'guide.md', content: guide }] });
      }
      return say('I handed in the whole guide.');
    }
    return say('Waiting for my team.');
  }

  if (name === TEAM.reviewer && work.action === 'review') {
    if (!done('factory_candidate_files').length) return call(tools, 'factory_candidate_files', { candidateId: work.candidateId });
    const listing = done('factory_candidate_files')[0].value;
    if (done('factory_candidate_files').length < 2) return call(tools, 'factory_candidate_files', { candidateId: work.candidateId, path: listing.files?.[0]?.path ?? 'part-1.md' });
    if (!done('factory_review').length) {
      const content = done('factory_candidate_files')[1].value?.text ?? '';
      const titled = /^# /m.test(content);
      return call(tools, 'factory_review', titled
        ? { candidateId: work.candidateId, accepted: true, rationale: 'It has a title and reads well.' }
        : { candidateId: work.candidateId, accepted: false, rationale: 'The part has no title.', findings: [{ id: 'title', requirement: 'A short part with a title.', description: 'Add a title line that starts with #.' }] });
    }
    return say('Review recorded.');
  }

  const part = PARTS.find((candidate) => candidate.taskId === work.taskId);
  if (part && (work.action === 'claim' || work.action === 'revise' || work.action === 'continue')) {
    if (name === 'ana' && work.action === 'claim' && !done('factory_message').length) return call(tools, 'factory_message', { recipient: 'ben', text: QUESTION, kind: 'question' });
    if (work.action === 'claim' && !done('factory_workflow').some((result) => result.value?.status === 'running')) return call(tools, 'factory_workflow', { action: 'claim', taskId: part.taskId });
    if (!done('factory_task_progress').length) return call(tools, 'factory_task_progress', { taskId: part.taskId, items: [{ content: 'A title', status: 'done' }, { content: 'Three short sentences', status: 'done' }] });
    if (!done('factory_submit_workspace').length) {
      const revise = work.action === 'revise';
      if (program && revise && part.taskId === 'part-2') rmSync(program, { force: true });
      // Part two's first hand-in forgets its title, so the reviewer sends it back once.
      const body = part.taskId === 'part-1' && !revise ? 'Yeast eats sugar. The bubbles make the dough rise.' : part.body;
      const content = part.taskId === 'part-2' && !revise ? `${body}\n` : `${part.title}\n\n${body}\n`;
      return call(tools, 'factory_submit_workspace', { taskId: part.taskId, submissionId: `${part.taskId}-v${revise ? 2 : 1}`, summary: `${part.taskId}.`,
        files: [{ path: part.file, content }, ...(part.taskId === 'part-1' ? [{ path: TEST_FILE, content: TEST_SOURCE }] : [])],
        ...(revise && part.taskId === 'part-2' ? { resolvedFindings: ['title'] } : {}) });
    }
    return say(`I handed in ${part.taskId}.`);
  }
  return say('Nothing for me right now.');
}

/** The next assistant message for one chat-completions request. */
export function planTeamCompletion(body, { program } = {}) {
  const messages = Array.isArray(body?.messages) ? body.messages : [];
  const tools = (Array.isArray(body?.tools) ? body.tools : []).map((tool) => tool?.function ?? tool).filter((tool) => tool?.name);
  const { userText, results } = turnOf(messages);
  if (tools.some((tool) => tool.name.endsWith('team_start'))) return chatPlan(tools, userText, results);
  const firstUser = text(messages.find((message) => message.role === 'user')?.content);
  const member = /You are ([A-Za-z0-9_.-]+), one agent of a FACTORY team/.exec(firstUser)?.[1];
  if (member) return memberPlan(tools, member, results, program);
  return say('Hello from the team stand-in.');
}
