import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FactoryTeam } from 'flujo-factory/team';
import { ANSWER, FINAL_PREFIX, QUESTION, TEAM, planTeamCompletion } from './team-brain.mjs';

/** Runs every member's turns the way FLUJO's team runner does: a member with something to do takes a turn, and accepted work is tested. */
async function play(team) {
  const conversations = new Map();
  const tools = (member) => member.tools.map((tool) => ({ type: 'function', function: { name: tool.name, description: tool.description, parameters: tool.inputSchema } }));
  for (let round = 0; round < 50; round += 1) {
    const goal = await team.supervisor().call('factory_workflow', { action: 'get', taskId: 'goal' });
    if (goal.status === 'accepted') return;
    let moved = false;
    for (const name of [TEAM.lead, ...TEAM.builders, TEAM.reviewer]) {
      const member = team.member(name);
      const { actions } = member.pending();
      if (!actions.length) continue;
      moved = true;
      const messages = conversations.get(name) ?? [];
      messages.push({ role: 'user', content: messages.length ? `Woken: ${JSON.stringify(actions)}` : member.prompt() });
      for (let step = 0; step < 20; step += 1) {
        const reply = planTeamCompletion({ messages, tools: tools(member) });
        messages.push(reply);
        if (!reply.tool_calls) break;
        for (const call of reply.tool_calls) {
          let content;
          try { content = JSON.stringify(await member.call(call.function.name, JSON.parse(call.function.arguments))); }
          catch (error) { content = `Error: ${error.message}`; }
          messages.push({ role: 'tool', tool_call_id: call.id, content });
        }
      }
      conversations.set(name, messages);
    }
    const { tasks } = await team.supervisor().call('factory_workflow', { action: 'list' });
    for (const task of tasks.filter((candidate) => candidate.status === 'verification')) {
      moved = true;
      await team.supervisor().call('factory_verification', { action: 'run', candidateId: task.candidate.id, gateId: task.gates[0].id });
    }
    assert.ok(moved, 'someone must have something to do while the job is open');
  }
  assert.fail('the team did not finish in 50 rounds');
}

test('the stand-in team finishes on a real FACTORY board: part one fails its test once, part two is sent back once and the builders message each other', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'team-brain-'));
  const team = new FactoryTeam(join(dir, 'board.sqlite'));
  t.after(() => { team.close(); rmSync(dir, { recursive: true, force: true }); });
  team.create({ mission: 'A guide', agents: [{ id: TEAM.lead, role: 'coordinator' }, ...TEAM.builders.map((id) => ({ id, parentId: TEAM.lead })), { id: TEAM.reviewer, role: 'verifier', parentId: TEAM.lead }] });
  const seen = [];
  t.after(team.subscribe(({ events }) => seen.push(...events)));
  await team.supervisor().call('factory_assign', { taskId: 'goal', assignee: TEAM.lead, problem: 'Write a guide', acceptance: 'Two parts', verificationPolicy: { mode: 'review-only', reason: 'Judgment.' } });
  await play(team);
  const { tasks } = await team.supervisor().call('factory_workflow', { action: 'list' });
  assert.deepEqual(tasks.map((task) => [task.taskId, task.status, task.candidate.round]), [['goal', 'accepted', 1], ['part-1', 'accepted', 2], ['part-2', 'accepted', 2]]);
  // The feed reports the board's changes as they happen; wait until both messages are in.
  const both = () => seen.filter((event) => event.type === 'message_sent').length >= 2;
  for (let step = 0; step < 2000 && !both(); step += 1) await new Promise((resolve) => setImmediate(resolve));
  const sent = seen.filter((event) => event.type === 'message_sent');
  assert.ok(sent.some((event) => event.from === 'ana' && event.to === 'ben' && event.text === QUESTION));
  assert.ok(sent.some((event) => event.from === 'ben' && event.to === 'ana' && event.text === ANSWER));
});

test('the stand-in chat proposes the team, then turns the lead\'s result into the final answer', () => {
  const tools = [{ name: 'team_start' }, { name: 'team_status' }];
  const start = planTeamCompletion({ tools, messages: [{ role: 'user', content: '/ultrateam Write a guide' }] });
  const args = JSON.parse(start.tool_calls[0].function.arguments);
  assert.equal(args.goal, 'Write a guide');
  assert.deepEqual(args.members.map((member) => member.role), ['lead', 'builder', 'builder', 'reviewer']);
  const final = planTeamCompletion({ tools, messages: [{ role: 'user', content: '[Agent result from boss · Ultrateam lead (x)]\nThe team\'s job was reviewed and accepted. The lead\'s answer:\n\n# Why bread rises\n\nWrite the final answer for the person from this.' }] });
  assert.ok(final.content.startsWith(FINAL_PREFIX));
  assert.match(final.content, /# Why bread rises/);
});
