#!/usr/bin/env node
// Ultrateam (#1706 step 5) as one repeatable browser check, with free local stand-in AIs: type
// "/ultrateam …" in an agent chat and watch a lead, two builders and a reviewer finish a two-part
// guide on a FACTORY board. One part is sent back and fixed, the two builders message each other, and the lead replaces
// a test whose program is gone.
// It drives a throwaway FLUJO (`npm run drive -- launch`) like a user. How to run it:
// docs/feature-map/talk.md ("Ultrateam").
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  EVIDENCE_DIR, gotoWithRetry, loadChromium, parseArgs, parseViewport, readState, routeUrl, save, settle,
} from '../flujo-drive.mjs';
import { STUB_MODEL_ID, startStubModel } from '../first-journey/stub-model.mjs';
import { ANSWER, FINAL_PREFIX, NEW_TEST, NEW_TEST_REASON, PARTS, QUESTION, TEAM, TEST_FILE, planTeamCompletion } from './team-brain.mjs';

export const JOB = 'Write a short guide for new bakers in two parts: why bread rises, and how to knead.';
const WAIT = 300_000;
const ADDED = { text: 'Draw a loaf for the cover', changed: 'Draw a warm loaf for the cover' };

export const USAGE = `Usage: node scripts/team-journey/run.mjs [--viewport WxH] [--base-url URL] [--out FOLDER]

Starts an Ultrateam in an agent chat on a throwaway FLUJO started with "npm run drive -- launch" (fresh
data folder, never port 4200), with a local stand-in AI it starts itself, and checks that the team (a
lead, two builders and a reviewer) finishes: one part is sent back and fixed, the builders message each
other, and the chat writes the final answer. Screenshots and accessibility snapshots of every stage,
plus report.json, are saved under ${path.join(EVIDENCE_DIR, 'team-journey')}. Exit code 0 means every
stage passed.`;

const visible = (locator) => locator.filter({ visible: true }).first();
const seeText = (scope, text, timeout = WAIT) => scope.getByText(text).filter({ visible: true }).first().waitFor({ timeout });
const card = (page) => visible(page.getByRole('region', { name: 'AI team' }));
const teamView = (page) => visible(page.getByRole('dialog', { name: 'AI team' }));
/** The question about one test: the smallest part of the page that has both its command and the button. */
const approve = (page, command) => page.locator('div').filter({ hasText: command }).filter({ has: page.getByRole('button', { name: 'Approve', exact: true }) }).last()
  .getByRole('button', { name: 'Approve', exact: true }).click({ timeout: WAIT });
const unfold = (page, name) => visible(teamView(page).getByRole('button', { name, expanded: false })).click({ timeout: WAIT });

async function postJson(baseUrl, route, body, log, attempts = 3) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      const response = await fetch(routeUrl(baseUrl, route), {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(WAIT),
      });
      const text = await response.text();
      if (!response.ok) throw new Error(`POST ${route}: ${response.status} ${text.slice(0, 300)}`);
      return JSON.parse(text);
    } catch (error) {
      if (attempt >= attempts || /: 4\d\d /.test(String(error?.message))) throw error;
      log(`! POST ${route} failed (${error.message}); trying again.`);
    }
  }
}

async function teamOf(baseUrl, conversationId) {
  const response = await fetch(routeUrl(baseUrl, `api/ultrateam?conversationId=${encodeURIComponent(conversationId)}`), { signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`GET api/ultrateam: ${response.status}`);
  return (await response.json()).teams.at(-1) ?? null;
}

export const STAGES = [
  {
    id: 'setup',
    title: 'Connect the stand-in AI, create an agent and open its chat',
    async run({ page, baseUrl, log, stub, notes }) {
      const run = randomUUID().slice(0, 8);
      const model = await postJson(baseUrl, 'api/model', { name: STUB_MODEL_ID, displayName: `Team stand-in AI ${run}`, provider: 'ollama', baseUrl: stub.url, ApiKey: 'ollama' }, log);
      const agent = await postJson(baseUrl, 'api/flow/model-agent', { creationId: randomUUID(), modelId: model.id, name: `Team chat ${run}`, servers: [] }, log);
      notes.flowId = agent.flowId;
      await gotoWithRetry(page, routeUrl(baseUrl, `chat?flow=${encodeURIComponent(agent.flowId)}`), log);
      await settle(page, log);
      await visible(page.getByRole('textbox', { name: 'Message' })).waitFor({ timeout: WAIT });
      // The saved agent's name (FLUJO may have tidied it) shows on the chat's agent chip once the chat has loaded.
      await seeText(page, agent.name);
      await page.getByText('Loading chat…').waitFor({ state: 'hidden', timeout: WAIT });
    },
  },
  {
    id: 'ultrateam-command',
    title: 'The command list offers /ultrateam; typing it starts a team and its card shows',
    async run({ page, log }) {
      const box = visible(page.getByRole('textbox', { name: 'Message' }));
      await box.fill('/ult');
      await visible(page.getByRole('listbox', { name: 'Commands' })).getByText('/ultrateam').waitFor({ timeout: WAIT });
      await box.fill(`/ultrateam ${JOB}`);
      await page.keyboard.press('Enter');
      await card(page).waitFor({ timeout: WAIT });
      // The card is a compact header; "Open" shows the whole team, with its board first.
      await visible(card(page).getByRole('button', { name: 'Open', exact: true })).click({ timeout: WAIT });
      await unfold(page, /^Members \(/);
      for (const member of [TEAM.lead, ...TEAM.builders, TEAM.reviewer]) await visible(teamView(page).getByRole('listitem', { name: member, exact: true })).waitFor({ timeout: WAIT });
      await settle(page, log);
    },
  },
  {
    id: 'team-tasks',
    title: 'The person adds a task, changes its text, gives it to the other builder and takes it back, each with Undo',
    async run({ page, baseUrl, log, notes }) {
      const conversationId = new URL(page.url()).searchParams.get('conversation');
      const view = teamView(page);
      const more = async (task, action) => {
        await visible(view.getByRole('button', { name: `More for ${task}` })).click({ timeout: WAIT });
        await visible(page.getByRole('menuitem', { name: action })).click({ timeout: WAIT });
      };
      const ownerIs = async (name) => {
        for (const until = Date.now() + WAIT; Date.now() < until; await page.waitForTimeout(250)) {
          if ((await teamOf(baseUrl, conversationId))?.tasks.find((task) => task.title === ADDED.changed)?.assignee === name) return;
        }
        throw new Error(`The added task never belonged to ${name}.`);
      };
      await visible(view.getByRole('button', { name: 'Add task' })).click({ timeout: WAIT });
      await visible(view.getByRole('textbox', { name: 'What should be done?' })).fill(ADDED.text);
      await visible(view.getByRole('button', { name: 'Add', exact: true })).click({ timeout: WAIT });
      await more(ADDED.text, 'Change the text');
      await visible(view.getByRole('textbox', { name: 'What should be done?' })).fill(ADDED.changed);
      await save(page, 'shot', path.join(notes.evidence, 'team-tasks-text.png'), log);
      await visible(view.getByRole('button', { name: 'Save' })).click({ timeout: WAIT });
      await seeText(page, `Text changed: ${ADDED.text}`);
      await more(ADDED.changed, 'Give to…');
      await save(page, 'shot', path.join(notes.evidence, 'team-tasks-give.png'), log);
      await visible(view.getByRole('group', { name: 'Give to…' }).getByRole('button', { name: TEAM.builders[1] })).click({ timeout: WAIT });
      await ownerIs(TEAM.builders[1]);
      const given = visible(page.getByText(`${TEAM.builders[1]} has it now: ${ADDED.changed}`));
      await visible(given.locator('..').getByRole('button', { name: 'Undo' })).click({ timeout: WAIT });
      await ownerIs(TEAM.builders[0]);
      await visible(view.getByRole('button', { name: new RegExp(`^${ADDED.changed}`) })).click({ timeout: WAIT });
      await visible(view.getByRole('button', { name: 'Changes', exact: true })).click({ timeout: WAIT });
      await seeText(view, /^new text · by you · /);
      await save(page, 'shot', path.join(notes.evidence, 'team-tasks-changes.png'), log);
      await more(ADDED.changed, 'Take back');
      await seeText(view, 'Taken back: 1');
      await save(page, 'shot', path.join(notes.evidence, 'team-tasks-taken-back.png'), log);
    },
  },
  {
    id: 'team-tests',
    title: 'Part one\'s test asks in the chat (this agent has no shell), fails once, and passes on the second hand-in',
    async run({ page, baseUrl, log, notes }) {
      const conversationId = new URL(page.url()).searchParams.get('conversation');
      if (!conversationId) throw new Error(`The chat has no conversation id in its address: ${page.url()}`);
      const partOne = async () => (await teamOf(baseUrl, conversationId))?.tasks.find((task) => task.taskId === PARTS[0].taskId);
      const reaches = async (tests, round) => {
        for (const until = Date.now() + WAIT; Date.now() < until; await page.waitForTimeout(500)) {
          const task = await partOne();
          if (task?.tests === tests && (task.round ?? 1) === round) return;
        }
        throw new Error(`Part one never showed the tests as "${tests}" in round ${round}: ${JSON.stringify(await partOne())}`);
      };
      for (const round of [1, 2]) {
        await reaches('asking', round);
        await seeText(teamView(page), 'Tests need your OK in the chat');
        await save(page, 'shot', path.join(notes.evidence, `team-tests-round-${round}.png`), log);
        await visible(teamView(page).getByRole('button', { name: 'Close' })).click({ timeout: WAIT });
        await teamView(page).waitFor({ state: 'hidden', timeout: WAIT });
        // The question comes into the open chat by itself, and outlives a reload although the chat's own run is over.
        if (round === 2) {
          await gotoWithRetry(page, page.url(), log);
          await settle(page, log);
        }
        await seeText(page, /run_tests/);
        await save(page, 'shot', path.join(notes.evidence, `team-tests-question-${round}.png`), log);
        await approve(page, TEST_FILE);
        await visible(card(page).getByRole('button', { name: 'Open', exact: true })).click({ timeout: WAIT });
      }
      await reaches('passed', 2);
      await seeText(teamView(page), 'Tests passed');
      await settle(page, log);
    },
  },
  {
    id: 'team-other-test',
    title: 'Part two\'s test cannot start any more: the lead replaces it alone, and the first hand-in and its review stay',
    async run({ page, baseUrl, log, notes }) {
      const conversationId = new URL(page.url()).searchParams.get('conversation');
      const partTwo = async () => (await teamOf(baseUrl, conversationId))?.tasks.find((task) => task.taskId === PARTS[1].taskId);
      for (const until = Date.now() + WAIT; Date.now() < until && (await partTwo())?.tests !== 'asking'; await page.waitForTimeout(500));
      const task = await partTwo();
      if (task?.tests !== 'asking' || !task.changedAt || task.round !== 2) throw new Error(`The lead did not replace part two's test: ${JSON.stringify(task)}`);
      await visible(teamView(page).getByRole('button', { name: /^Write part two/ })).click({ timeout: WAIT });
      await seeText(teamView(page), ['node', ...NEW_TEST.args].join(' '));
      await visible(teamView(page).getByRole('button', { name: 'Changes', exact: true })).click({ timeout: WAIT });
      await seeText(teamView(page), new RegExp(`^new tests · by ${TEAM.lead} · .*${NEW_TEST_REASON}$`));
      await seeText(teamView(page), /^Tests: .*page-check.* part-2\.md$/);
      await teamView(page).getByText(/^Tests: .*page-check/).scrollIntoViewIfNeeded();
      await save(page, 'shot', path.join(notes.evidence, 'team-other-test-changes.png'), log);
      await visible(teamView(page).getByRole('button', { name: 'Close' })).click({ timeout: WAIT });
      await teamView(page).waitFor({ state: 'hidden', timeout: WAIT });
      await approve(page, 'part-2.md');
      await visible(page.getByRole('button', { name: 'Stop', exact: true })).waitFor({ state: 'hidden', timeout: 10_000 });
      await visible(card(page).getByRole('button', { name: 'Open', exact: true })).click({ timeout: WAIT });
    },
  },
  {
    id: 'team-works',
    title: 'The team finishes: part two is sent back and fixed, and the builders message each other',
    async run({ page, baseUrl, log, notes }) {
      await seeText(teamView(page), 'Done: the reviewer accepted the whole job');
      const url = new URL(page.url());
      const conversationId = url.searchParams.get('conversation');
      if (!conversationId) throw new Error(`The chat has no conversation id in its address: ${page.url()}`);
      const team = await teamOf(baseUrl, conversationId);
      notes.team = { teamId: team.teamId, status: team.status, tasks: team.tasks.map((task) => [task.taskId, task.status, task.round ?? 1]), members: team.members.map((member) => [member.name, member.role, member.turns]) };
      if (team.status !== 'finished') throw new Error(`The team is ${team.status}, not finished.`);
      const sentBack = team.tasks.find((task) => task.taskId === PARTS[1].taskId);
      if (sentBack?.round !== 2) throw new Error(`Part two should have been handed in twice: ${JSON.stringify(sentBack)}`);
      if (!team.tasks.every((task) => task.column === 'done')) throw new Error(`Not every task is accepted: ${JSON.stringify(notes.team.tasks)}`);
      const said = (from, to, text) => team.messages.some((message) => message.from === from && message.to === to && message.text === text);
      if (!said('ana', 'ben', QUESTION) || !said('ben', 'ana', ANSWER)) throw new Error(`The builders did not message each other: ${JSON.stringify(team.messages)}`);
      await unfold(page, /^Messages \(/);
      await seeText(teamView(page), QUESTION);
      await seeText(teamView(page), ANSWER);
      await settle(page, log);
    },
  },
  {
    id: 'team-board',
    title: 'The board shows every task accepted, both parts after a second round',
    async run({ page, log }) {
      await visible(teamView(page).getByRole('group', { name: 'Accepted' })).getByText('round 2').nth(1).waitFor({ timeout: WAIT });
      await settle(page, log);
    },
  },
  {
    id: 'team-graph',
    title: 'The picture replays who talked to whom',
    async run({ page }) {
      await unfold(page, 'Who talked to whom');
      await visible(teamView(page).getByRole('img', { name: 'Who talked to whom' })).waitFor({ timeout: WAIT });
      await seeText(teamView(page), TEAM.builders[1]);
      await visible(teamView(page).getByRole('button', { name: 'Play' })).click({ timeout: WAIT });
      await seeText(teamView(page), /Message 2 of \d+/);
    },
  },
  {
    id: 'final-answer',
    title: 'The lead\'s accepted answer comes back into the chat and the chat writes the final answer',
    async run({ page, log }) {
      await visible(teamView(page).getByRole('button', { name: 'Close' })).click({ timeout: WAIT });
      await teamView(page).waitFor({ state: 'hidden', timeout: WAIT });
      await seeText(page, FINAL_PREFIX);
      await seeText(page, 'Why bread rises');
      await settle(page, log);
    },
  },
  {
    id: 'machines-teams',
    title: 'The page Machines lists the team and opens its board',
    async run({ page, baseUrl, log }) {
      await gotoWithRetry(page, routeUrl(baseUrl, 'fleet'), log);
      await settle(page, log);
      await visible(page.getByRole('combobox', { name: 'Show' })).click({ timeout: WAIT });
      await page.getByRole('option', { name: 'Only teams' }).click({ timeout: WAIT });
      await visible(page.getByRole('link').filter({ hasText: JOB.slice(0, 40) })).click({ timeout: WAIT });
      await visible(page.getByRole('group', { name: 'Accepted' })).getByText('round 2').nth(1).waitFor({ timeout: WAIT });
      await settle(page, log);
    },
  },
];

export async function runTeamJourney({ baseUrl, viewport, out, log = console.log }) {
  const folder = mkdtempSync(path.join(tmpdir(), 'flujo-team-journey-'));
  const program = path.join(folder, process.platform === 'win32' ? 'page-check.exe' : 'page-check');
  writeFileSync(program, '', { mode: 0o755 });
  const stub = await startStubModel({ plan: (body) => planTeamCompletion(body, { program }) });
  const evidence = path.join('team-journey', out);
  const report = { startedAt: new Date().toISOString(), baseUrl, viewport, stubModel: stub.url, stages: [], notes: { evidence }, problems: [] };
  let browser;
  let failed = false;
  try {
    browser = await loadChromium();
    const context = await browser.newContext({ viewport, locale: 'en-US' });
    await context.addInitScript(() => { try { localStorage.setItem('flujo.locale', 'en'); } catch { /* storage blocked */ } });
    const page = await context.newPage();
    page.on('pageerror', (error) => report.problems.push(`page error: ${error.message}`));
    page.on('console', (message) => { if (message.type() === 'error') report.problems.push(`console error: ${message.text().slice(0, 300)}`); });
    for (const stage of STAGES) {
      const started = Date.now();
      try {
        await stage.run({ page, baseUrl, log, stub, notes: report.notes });
        await save(page, 'shot', path.join(evidence, `${stage.id}.png`), log);
        await save(page, 'aria', path.join(evidence, `${stage.id}.yml`), log);
        report.stages.push({ id: stage.id, ok: true, seconds: (Date.now() - started) / 1000 });
        log(`✓ ${stage.title} (${((Date.now() - started) / 1000).toFixed(1)}s)`);
      } catch (error) {
        failed = true;
        report.stages.push({ id: stage.id, ok: false, seconds: (Date.now() - started) / 1000, error: error.message.split('\n')[0] });
        log(`✗ ${stage.title}: ${error.message.split('\n')[0]}`);
        await save(page, 'shot', path.join(evidence, `${stage.id}-failed.png`), log).catch(() => undefined);
        await save(page, 'aria', path.join(evidence, `${stage.id}-failed.yml`), log).catch(() => undefined);
        break;
      }
    }
  } catch (error) {
    failed = true;
    report.problems.push(`The browser did not start: ${error.message.split('\n')[0]}`);
  } finally {
    await browser?.close();
    report.stubCalls = stub.events.map(({ kind, offeredTools, calledTools, answered }) => ({ kind, offeredTools, calledTools, answered }));
    await stub.close();
    rmSync(folder, { recursive: true, force: true });
    const target = path.join(EVIDENCE_DIR, evidence, 'report.json');
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, `${JSON.stringify({ ...report, finishedAt: new Date().toISOString(), passed: !failed }, null, 2)}\n`);
    log(`Report: ${target}`);
  }
  for (const problem of report.problems.slice(0, 20)) log(`! ${problem}`);
  return failed ? 1 : 0;
}

export async function main(argv = process.argv.slice(2), log = console.log) {
  const { command: name, options } = parseArgs(['run', ...argv]);
  if (name !== 'run' || options.help) {
    log(USAGE);
    return options.help ? 0 : 1;
  }
  const baseUrl = options['base-url'] || readState()?.baseUrl;
  if (!baseUrl) throw new Error('No instance to drive. Run "npm run drive -- launch" first, or pass --base-url.');
  if (new URL(baseUrl).port === '4200') throw new Error('Refusing to drive port 4200: it is the everyday FLUJO with real data.');
  const viewport = parseViewport(options.viewport);
  const out = typeof options.out === 'string' ? options.out : `${viewport.width}x${viewport.height}`;
  return runTeamJourney({ baseUrl, viewport, out, log });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((code) => { process.exitCode = code; }, (error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
