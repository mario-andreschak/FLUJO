#!/usr/bin/env node
// Several people on one FLUJO, checked the way they would use it (#574, #575). Two throwaway FLUJOs
// from the production build, each with an empty data folder on a free port (never 4200):
//  1. scripts/check-multi-user.mjs: two people each see only their own workspace (every kind of
//     request to the other one's answers like a workspace that does not exist), the team rules,
//     and two browser steps (sign in; open the other person's workspace link).
//  2. Two browsers at once, through the screens only: Anna turns on sign-in and adds Ben; Ben signs
//     in and gets his own workspace; Anna makes a team with a team workspace and an agent in it; both open the agent and see that the
//     other is there too; both change it and both changes stay; the change history names both
//     and restores Ben's version; Ben copies his own agent
//     into the team and asks FLUJO in a chat what is in it; he presses every button his pages offer
//     and none ends in a refusal. While he is writing, Anna makes him a viewer, takes him out of the
//     team and turns him off: he reads what happened, and his text is saved once he may again. As a
//     viewer he opens every page and no window, red line or refused request meets him, and on the page of
//     one agent, one automation and one app every field is off and what is still offered is not refused. Anna removes
//     Ben and his next visit is refused; Anna turns sign-in off again. Run `npm run build` first.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { checkMultiUser } from '../check-multi-user.mjs';
import { EVIDENCE_DIR, loadChromium, parseArgs, parseViewport, runStep, save } from '../flujo-drive.mjs';
import { SAVED, newAgentSteps } from '../first-journey/build-agent.mjs';
import { startProductionFlujo } from '../first-journey/production.mjs';
import { STUB_FINAL_PREFIX, startStubModel } from '../first-journey/stub-model.mjs';
import { appAgent, stubModelConfig } from '../feature-steps/setups.mjs';
import { openEveryPage, pressWhatIsOffered, seeThatFieldsAreOff } from './looking.mjs';

const EVIDENCE = 'multi-user';
const WAIT = 120_000;

export const USAGE = `Usage: node scripts/multi-user-journey/run.mjs [--viewport WxH]

Checks several people on one FLUJO: the two-person isolation and team checks of
scripts/check-multi-user.mjs (with its browser steps), then a team journey in two browsers at once
through the screens. Each part starts its own throwaway FLUJO from the production build ("npm run
build" first) and deletes it at the end. Screenshots, accessibility snapshots and report.json are
saved under ${path.join(EVIDENCE_DIR, EVIDENCE)}. Exit code 0 means every check passed.`;

/** Plain names for the team journey; passwords are made per run and never leave this process. */
export function journeyPeople(suffix = randomBytes(3).toString('hex')) {
  const password = () => `journey ${randomBytes(12).toString('base64url')} words`;
  return {
    anna: { name: `anna-${suffix}`, display: 'Anna', password: password() },
    ben: { name: `ben-${suffix}`, display: 'Ben', password: password() },
    team: `Check team ${suffix}`,
    workspace: `check-team-${suffix}`,
    flow: 'Team notes',
    benFlow: 'Ben notes',
    asker: 'Ask FLUJO',
    automation: 'Notes every morning',
  };
}

const goto = (route) => ({ do: 'goto', route });
const click = (role, name, extra = {}) => ({ do: 'click', role, name, ...extra });
const fill = (label, value, extra = {}) => ({ do: 'fill', label, value, exact: true, ...extra });
const see = (text, extra = {}) => ({ do: 'expect-text', text, ...extra });
const waitFor = (role, name, extra = {}) => ({ do: 'wait-for', role, name, timeout: WAIT, ...extra });

const BEN_TEXT = 'Notes for the whole team.';
const BEN_TASK = 'Ben: keep notes for the weekly meeting.';
const ANNA_TASK = 'Anna: keep notes for the planning day.';
const ANNA_AGAIN = 'Anna: keep notes for every meeting.';
const WHILE_VIEWER = 'Ben: written while Anna made him a viewer.';
const WHILE_REMOVED = 'Ben: written while Anna took him out of the team.';
const WHILE_OFF = 'Ben: written while Anna turned him off.';
const instructions = (text) => fill('What should it do?', text);

/** Saves something as the person whose browser this is, the way the pages do. */
export const saveAs = (page, route, body) => page.evaluate(async ([url, sent]) => {
  const answer = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(sent) });
  if (!answer.ok) throw new Error(`POST ${url} answered ${answer.status}: ${(await answer.text()).slice(0, 300)}`);
}, [route, body]);

/** Each stage acts in one person's browser and checks what that person sees. */
export function teamStages(people) {
  const { anna, ben, team, workspace } = people;
  const teamSection = { role: 'region', name: `Team ${team}`, exact: true };
  const inWorkspace = (name) => (route) => `${route}${route.includes('?') ? '&' : '?'}workspace=${name}`;
  const inTeam = inWorkspace(workspace);
  const inOwn = inWorkspace(ben.name);
  const copyDialog = `Copy “${people.benFlow}” to another workspace`;
  const openAgent = [goto(inTeam('/flows')), click('link', people.flow), click('button', 'Edit', { exact: true }), waitFor('tab', 'Build')];
  const membersOfTeam = { role: 'list', name: `Members of ${team}` };
  const choose = (menu, item, within) => [click('button', menu, { within }), click('menuitem', item, { exact: true })];
  const showTeams = click('button', 'Teams', { exact: true });
  const openTeam = [goto('/settings?section=users'), showTeams, waitFor('region', `Team ${team}`, { exact: true })];
  const makeBen = (role) => [...choose(`More for ${ben.display}`, `Role: ${role}`, membersOfTeam), see(role, { within: membersOfTeam })];
  const adding = { role: 'dialog', name: `Add somebody to ${team}` };
  const addBen = [
    click('button', 'Add somebody…', { within: teamSection }), { do: 'select', label: 'Who', option: ben.display, within: adding },
    click('button', 'Add to team', { within: adding }), see(ben.display, { within: membersOfTeam }),
  ];
  const everybody = { role: 'list', name: 'People' };
  const turnBen = (name) => choose(`More for ${ben.display}`, name, everybody);
  const removeBen = choose(`More for ${ben.display}`, 'Remove', membersOfTeam);
  const signInAgain = { exact: false, within: { role: 'dialog', name: 'Your sign-in has ended.' } };
  const LOOK_ONLY = 'You can look here. Ask an owner of the team if you want to change something.';
  const WHO_CAN_START = 'Only people who may use the computer FLUJO runs on can start this. An admin can allow it.';
  const WORKS_WITHOUT = 'only people who may use the computer FLUJO runs on can start it.';
  const askFlujo = (place) => [
    goto(place('/flows')), click('link', people.asker), click('button', 'Chat', { exact: true }), waitFor('button', `Who answers: ${people.asker}`),
    fill('Message', 'Please use list_flows'), click('button', 'Send', { exact: true }),
  ];
  const makeAsker = (place) => async ({ page, stub }) => {
    await saveAs(page, place('/api/model'), stubModelConfig(stub));
    await saveAs(page, place('/api/flow'), appAgent('ask-flujo', people.asker, 'flujo', ['list_flows']));
  };
  const isSaved = (text) => [SAVED, goto(inTeam('/flows')), click('link', people.flow), click('button', 'Edit', { exact: true }), waitFor('tab', 'Build'), see(text)];
  const onTheWay = [];
  const writesOnASlowLine = (text) => [
    ['ben', openAgent],
    ['ben', ({ page }) => page.route('**/*', async (route) => {
      if (route.request().method() !== 'GET') await new Promise((arrive) => onTheWay.push(arrive));
      await route.continue();
    })],
    ['ben', [instructions(text)]],
  ];
  const lineIsFast = ['ben', async ({ page }) => {
    onTheWay.splice(0).forEach((arrive) => arrive());
    await page.unrouteAll({ behavior: 'wait' });
  }];
  const buildAgent = (inPlace, name, text) => [goto(inPlace('/flows?new=agent')), ...newAgentSteps({ name, instructions: text })];
  return [
    { id: 'anna-turns-on-sign-in', who: 'anna', title: 'Anna turns on sign-in for several people in Settings', steps: [
      goto('/settings?section=users'),
      fill('Your sign-in name', anna.name), fill('Display name', anna.display), fill('Password', anna.password), fill('Repeat password', anna.password),
      click('button', 'Turn on sign-in'), see(`Signed in as`),
    ] },
    { id: 'anna-adds-ben', who: 'anna', title: 'Anna adds Ben as a person', steps: [
      click('button', 'Add a person'), fill('Name', ben.display, { exact: true }), fill('Name for signing in', ben.name), fill('Password', ben.password),
      click('button', 'Add person', { exact: true }), see(`${ben.display} can sign in now, with the name ${ben.name}.`),
      see(ben.display, { within: everybody }),
    ] },
    // Someone with no workspace gets a personal one at their first sign-in, so Ben signs in before he joins a team.
    { id: 'ben-signs-in', who: 'ben', title: 'Ben signs in and lands in his own new workspace', steps: [
      goto('/owner/login'), see('Sign in to FLUJO'), fill('Name', ben.name, { exact: false }), fill('Password', ben.password, { exact: false }), click('button', 'Sign in', { exact: true }),
      waitFor('button', `Current workspace: ${ben.name}`),
    ] },
    { id: 'anna-makes-team', who: 'anna', title: 'Anna makes a team, adds Ben as a member and makes a team workspace', steps: [
      showTeams, click('button', 'Make a team'), fill('Team name', team), { do: 'select', label: 'First owner (optional)', option: anna.display, exactOption: false },
      click('button', 'Make team', { exact: true }), waitFor('region', `Team ${team}`, { exact: true }),
      ...addBen,
      ...choose(`More for the team ${team}`, 'New workspace for the team…', teamSection),
      fill('Name', workspace, { within: { role: 'dialog', name: `New workspace for ${team}` } }),
      click('button', 'Create', { exact: true }),
      click('button', `Open ${workspace}`, { within: teamSection }),
    ] },
    { id: 'anna-builds-team-agent', who: 'anna', title: 'Anna makes an agent in the team workspace', steps: buildAgent(inTeam, people.flow, 'Keep notes for the team.') },
    { id: 'ben-opens-team-workspace', who: 'ben', title: 'Ben opens the team workspace and finds Anna’s agent', steps: [
      goto(inTeam('/flows')), waitFor('link', people.flow),
    ] },
    { id: 'both-open-the-agent', title: 'Both open the agent and each sees the other is editing it', turns: [
      ['anna', openAgent], ['ben', [...openAgent, see(`Also here: ${anna.display}.`)]], ['anna', [see(`Also here: ${ben.display}.`)]],
    ] },
    { id: 'both-change-it', title: 'Ben says what it does, Anna writes its instructions: both changes are in the agent', turns: [
      ['ben', [click('button', 'Add what this agent does'), fill('What this agent does', BEN_TEXT), { do: 'press', key: 'Enter' }, SAVED]],
      ['anna', [instructions(ANNA_TASK), SAVED, ...openAgent, see(BEN_TEXT), see(ANNA_TASK)]],
    ] },
    { id: 'same-text', title: 'Both write the same field: the newest text counts, the earlier one stays under Versions', turns: [
      ['ben', [...openAgent, instructions(BEN_TASK), SAVED]],
      ['anna', [...openAgent, see(BEN_TASK), instructions(ANNA_AGAIN), SAVED]],
    ] },
    { id: 'history-and-restore', who: 'anna', title: 'Versions names both, and Ben’s version comes back', steps: [
      click('tab', 'Versions'), see(`, ${anna.display}`), see(`, ${ben.display}`),
      // Newest first: Anna's text is in use, and Ben's is the first one that can come back.
      click('button', 'Compare', { exact: true }), waitFor('dialog', 'Compare versions'), see(BEN_TASK, { within: { role: 'dialog', name: 'Compare versions' } }),
      click('button', 'Use the version', { within: { role: 'dialog', name: 'Compare versions' } }),
      click('tab', 'Build'), see(BEN_TASK),
    ] },
    { id: 'ben-copies-into-team', who: 'ben', title: 'Ben copies an agent of his own into the team workspace, without his keys', steps: [
      ...buildAgent(inOwn, people.benFlow, 'Remember what Ben asked.'),
      click('tab', 'Share'), click('button', `Copy to a team workspace: ${people.benFlow}`),
      waitFor('dialog', copyDialog),
      see('Keys, passwords and sign-ins are not copied.', { within: { role: 'dialog', name: copyDialog } }),
      { do: 'select', label: 'Copy into', option: workspace, within: { role: 'dialog', name: copyDialog } },
      click('button', 'Copy', { exact: true, within: { role: 'dialog', name: copyDialog } }),
      see(`Copied “${people.benFlow}” to ${workspace}.`, { within: { role: 'dialog', name: copyDialog } }),
      click('button', 'Done', { exact: true, within: { role: 'dialog', name: copyDialog } }),
      goto(inTeam('/flows')), waitFor('link', people.benFlow),
    ] },
    // Nobody with host access was ever in Ben's own workspace, so none of its apps run. In the team's they do since Anna made it.
    { id: 'ben-reads-who-can-start-flujo', title: 'In his own workspace Ben may not start the app FLUJO: the chat and the page of the apps say who can', turns: [
      ['ben', makeAsker(inOwn)],
      ['ben', [...askFlujo(inOwn), see(WORKS_WITHOUT, { timeout: WAIT }), goto(inOwn('/mcp')), see(WHO_CAN_START, { within: { role: 'region', name: 'Does not start' } })]],
    ] },
    { id: 'ben-asks-flujo', title: 'In the team workspace, where the app runs, FLUJO tells Ben what is in it', turns: [
      ['anna', makeAsker(inTeam)],
      ['ben', [...askFlujo(inTeam), see(STUB_FINAL_PREFIX, { timeout: WAIT }), see(people.benFlow)]],
    ] },
    { id: 'ben-presses-what-is-offered', title: 'Ben presses every button his pages offer: none ends in a refusal', turns: [
      ['ben', ({ page, baseUrl, log }) => pressWhatIsOffered({ page, baseUrl, inWorkspace: inTeam, log })],
    ] },
    { id: 'ben-becomes-a-viewer-while-writing', title: 'Anna makes Ben a viewer while he writes: he reads that he may look, and his text is saved once he is a member again', turns: [
      ...writesOnASlowLine(WHILE_VIEWER), ['anna', [...openTeam, ...makeBen('Viewer')]], lineIsFast,
      ['ben', [see(LOOK_ONLY), see(WHILE_VIEWER)]],
      ['anna', makeBen('Member')],
      ['ben', [{ do: 'expect-no-text', text: LOOK_ONLY }, ...isSaved(WHILE_VIEWER)]],
    ] },
    { id: 'ben-is-removed-while-writing', title: 'Anna takes Ben out of the team while he writes: he can copy his text, and it is saved once he is back', turns: [
      ...writesOnASlowLine(WHILE_REMOVED),
      ['anna', [...openTeam, ...removeBen]], lineIsFast,
      ['ben', [
        waitFor('heading', `You can no longer open ${workspace}.`),
        click('button', 'Copy my text'), see('Copied'), waitFor('button', 'To my workspace'),
      ]],
      ['anna', addBen],
      ['ben', [{ do: 'expect-no-text', text: 'You can no longer open' }, ...isSaved(WHILE_REMOVED)]],
    ] },
    { id: 'ben-is-turned-off-while-writing', title: 'Anna turns Ben off while he writes: he signs in again on the same page, and his text is saved', turns: [
      ...writesOnASlowLine(WHILE_OFF), ['anna', [...turnBen('Turn off'), see(`Turned off ${ben.display}.`)]], lineIsFast,
      ['ben', [waitFor('heading', 'Your sign-in has ended.')]],
      ['anna', [...turnBen('Turn on'), see(`Turned on ${ben.display}.`)]],
      ['ben', [
        fill('Name', ben.name, signInAgain), fill('Password', ben.password, signInAgain), click('button', 'Sign in', { exact: true }),
        { do: 'expect-no-text', text: 'Your sign-in has ended.' }, ...isSaved(WHILE_OFF),
      ]],
    ] },
    { id: 'ben-looks-at-every-page', title: 'As a viewer Ben opens every page: no window, no red line, no refused request', turns: [
      ['anna', makeBen('Viewer')],
      ['ben', ({ page, baseUrl }) => openEveryPage({ page, baseUrl, inWorkspace: inTeam, lineOnTop: LOOK_ONLY })],
    ] },
    { id: 'ben-looks-at-single-things', title: 'As a viewer Ben opens one agent, one automation and one app: no field can be changed, and no button ends in a refusal', turns: [
      ['anna', ({ page }) => saveAs(page, inTeam('/api/planned-executions'), {
        id: 'team-notes', name: people.automation, enabled: false, flowId: 'ask-flujo', prompt: 'Look at the notes.', trigger: { type: 'schedule', cron: '0 9 * * *' },
      })],
      ['ben', async ({ page, baseUrl, log }) => {
        const pages = [
          ['/flows?flow=ask-flujo&mode=edit&view=list', people.asker], ['/flows?flow=ask-flujo&mode=edit&view=map', people.asker],
          ['/automation/triggers?automation=team-notes', people.automation], ['/mcp?server=flujo', 'FLUJO'],
        ];
        await seeThatFieldsAreOff({ page, baseUrl, inWorkspace: inTeam, pages });
        await pressWhatIsOffered({ page, baseUrl, inWorkspace: inTeam, pages: pages.map(([route]) => route), log });
        await runStep(page, goto(inTeam(pages[0][0])), baseUrl, () => {});
      }],
    ] },
    { id: 'anna-removes-ben', who: 'anna', title: 'Anna removes Ben from the team; his next visit to the team workspace is refused', steps: [
      ...openTeam, ...removeBen,
    ] },
    { id: 'ben-is-cut-off', who: 'ben', title: 'Ben no longer reaches the team workspace', steps: [
      { do: 'goto', route: inTeam('/flows'), deadEnd: true }, see(`The workspace “${workspace}” in this link was not found`),
    ] },
    { id: 'anna-turns-off-sign-in', who: 'anna', title: 'Anna turns sign-in for several people off again', steps: [
      goto('/settings?section=users'), click('button', 'Turn off sign-in for several people'), click('button', 'Yes, turn it off'),
      see('Sign-in is off'),
    ] },
  ];
}

async function newPerson(browser, viewport, report, who) {
  const context = await browser.newContext({ viewport, locale: 'en-US' });
  await context.addInitScript(() => { try { localStorage.setItem('flujo.locale', 'en'); } catch { /* storage blocked */ } });
  const page = await context.newPage();
  page.on('pageerror', (error) => report.problems.push(`${who}: page error: ${error.message.split('\n')[0]}`));
  page.on('console', (message) => { if (message.type() === 'error') report.problems.push(`${who}: console error: ${message.text().slice(0, 300)}`); });
  return { context, page };
}

const NAMES = { anna: 'Anna', ben: 'Ben' };
/** Who does what in a stage, one after the other: a list of steps, or a function that gets the person's page. */
export const turnsOf = ({ who, steps, turns = [[who, steps]] }) => turns;

async function runSteps(page, steps, baseUrl, where) {
  for (const [index, step] of steps.entries()) {
    try {
      await runStep(page, step, baseUrl, () => {});
    } catch (error) {
      throw new Error(`${where} step ${index + 1} (${step.do} ${step.name ?? step.label ?? step.text ?? step.route ?? ''}): ${String(error.message).split('\n')[0]}`);
    }
  }
}

/** The team journey in two browsers on one fresh FLUJO. */
export async function runTeamJourney({ baseUrl, viewport, log, report, people = journeyPeople() }) {
  const browser = await loadChromium();
  const stub = await startStubModel();
  try {
    const persons = { anna: await newPerson(browser, viewport, report, 'Anna'), ben: await newPerson(browser, viewport, report, 'Ben') };
    for (const stage of teamStages(people)) {
      const started = Date.now();
      try {
        const turns = turnsOf(stage);
        for (const [who, does] of turns) {
          const { page } = persons[who];
          if (typeof does === 'function') await does({ page, baseUrl, stub, log });
          else await runSteps(page, does, baseUrl, NAMES[who]);
        }
        for (const who of new Set(turns.map(([name]) => name))) {
          await save(persons[who].page, 'shot', path.join(EVIDENCE, 'team', `${stage.id}-${who}.png`), () => {});
          await save(persons[who].page, 'aria', path.join(EVIDENCE, 'team', `${stage.id}-${who}.yml`), () => {});
        }
        report.team.push({ id: stage.id, ok: true, seconds: (Date.now() - started) / 1000 });
        log(`✓ ${stage.title}`);
      } catch (error) {
        report.team.push({ id: stage.id, ok: false, seconds: (Date.now() - started) / 1000, error: error.message.split('\n')[0] });
        log(`✗ ${stage.title}: ${error.message.split('\n')[0]}`);
        for (const who of ['anna', 'ben']) {
          await save(persons[who].page, 'shot', path.join(EVIDENCE, 'team', `${stage.id}-failed-${who}.png`), () => {}).catch(() => undefined);
          await save(persons[who].page, 'aria', path.join(EVIDENCE, 'team', `${stage.id}-failed-${who}.yml`), () => {}).catch(() => undefined);
        }
        return false;
      }
    }
    return true;
  } finally {
    await stub.close();
    await browser.close();
  }
}

export async function runJourney({ viewport, log = console.log, start = startProductionFlujo }) {
  const evidenceDir = path.join(EVIDENCE_DIR, EVIDENCE);
  rmSync(evidenceDir, { recursive: true, force: true });
  mkdirSync(evidenceDir, { recursive: true });
  const report = { startedAt: new Date().toISOString(), viewport, isolation: undefined, team: [], problems: [] };
  let isolationOk = false;
  let teamOk = false;
  try {
    log('Part 1: two people, each in a private workspace (scripts/check-multi-user.mjs)');
    const first = await start({ logFile: path.join(evidenceDir, 'flujo-isolation.log'), log });
    try {
      const summary = await checkMultiUser({ url: first.baseUrl, browserSteps: path.join(evidenceDir, 'step-files') });
      report.isolation = { ok: summary.ok, checks: summary.checks, failed: summary.failed };
      isolationOk = summary.ok;
      log(`${summary.ok ? '✓' : '✗'} ${summary.checks - summary.failed.length} of ${summary.checks} isolation and team checks passed`);
      for (const failed of summary.failed) log(`  ✗ ${failed.name}: ${JSON.stringify(failed.detail).slice(0, 300)}`);
    } finally {
      await first.stop();
    }
    log('\nPart 2: a team in two browsers at once');
    const second = await start({ logFile: path.join(evidenceDir, 'flujo-team.log'), log });
    try {
      teamOk = await runTeamJourney({ baseUrl: second.baseUrl, viewport, log, report });
    } finally {
      await second.stop();
    }
  } catch (error) {
    report.problems.push(`The run stopped: ${String(error.message ?? error).split('\n')[0]}`);
    log(`✗ The run stopped: ${error.message}`);
  }
  const pageErrors = report.problems.filter((problem) => problem.includes('page error:'));
  const passed = isolationOk && teamOk && pageErrors.length === 0 && !report.problems.some((problem) => problem.startsWith('The run stopped'));
  if (pageErrors.length) log(`✗ ${pageErrors.length} error(s) crashed code on the page: ${pageErrors[0]}`);
  writeFileSync(path.join(evidenceDir, 'report.json'), `${JSON.stringify({ ...report, finishedAt: new Date().toISOString(), passed }, null, 2)}\n`);
  log(`\n${passed ? 'Several people on one FLUJO: every check passed.' : 'Several people on one FLUJO: some checks failed.'} Report: ${evidenceDir}`);
  return passed ? 0 : 1;
}

export async function main(argv = process.argv.slice(2), log = console.log, { start } = {}) {
  const { options } = parseArgs(['run', ...argv]);
  if (options.help) {
    log(USAGE);
    return 0;
  }
  return runJourney({ viewport: parseViewport(options.viewport ?? '1600x900'), log, ...(start ? { start } : {}) });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((code) => { process.exitCode = code; }, (error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
