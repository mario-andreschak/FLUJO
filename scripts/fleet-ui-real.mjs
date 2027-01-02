#!/usr/bin/env node
// Real proof of the page Machines (#1888, #1894): starts two throwaway FLUJOs from this checkout, gives the second one a
// few AI models and an app, connects them through the page in a real browser (an invitation made on B, pasted on A)
// and photographs what a person sees on a desktop (1440×900) and a phone (390×844): the page with one computer, the
// invitation, B in the list and on the map, B's details with what it has, the FLUJO B opened from A, "Use here", an app
// whose shown name follows B without being cut off, a copy, the cloud accounts with the Modal login found on this
// computer (never used) and what happened. A has no address of its own (no FLUJO_FLEET_PUBLIC_URL, home network off), so
// its invitation shows how to give it one; B's details also show what B may do on A (changed and saved for real), B's
// addresses, and a team started on B with B's AIs (a free local stand-in AI this script starts), shown at work and
// stopped again. Both FLUJOs and the stand-in AI are stopped and their data folders removed at the end, whatever happened.
//
//   node scripts/fleet-ui-real.mjs --out <folder> [--mode start|dev] [--look light|dark] [--ready-minutes 15] [--keep]
//
// `--mode start` (the default) needs a production build of this checkout. Keep the pictures outside the repository.
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { openSetup } from './chat-page.mjs';
import { gotoWithRetry, loadChromium, settle } from './flujo-drive.mjs';
import { OWNER_WRITE, call, newSealSecret, startInstance, stopInstance, stopOnSignal, waitReady } from './fleet-instances.mjs';
import { STUB_MODEL_ID, startStubModel } from './first-journey/stub-model.mjs';

function option(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? fallback : process.argv[index + 1];
}

const out = option('out');
if (!out) {
  console.error('Usage: node scripts/fleet-ui-real.mjs --out <folder> [--mode start|dev] [--look light|dark] [--ready-minutes 15] [--keep]');
  process.exit(1);
}
const proofDir = path.resolve(out);
const mode = option('mode', 'start');
const look = option('look', 'dark');
const readyMs = Number(option('ready-minutes', '15')) * 60_000;
const keep = process.argv.includes('--keep');
const WAIT = 180_000;
const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const B_NAME = 'Machine B';
const LONG_B_NAME = 'Rechner im Arbeitszimmer mit sehr langem Namen';
const CUSTOM_TOOL_NAME = 'notes-for-me';
const ALONE = 'Add another computer, and your AIs can work there too.';
const STAND_IN = 'Stand-in AI (local)';
const TEAM_GOAL = 'Tidy the notes folder and write a short index';
const hasModalLogin = existsSync(path.join(homedir(), '.modal.toml'));
const log = (line) => console.log(line);

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
  return Boolean(ok);
}

async function shootFailure(page, name) {
  await page.screenshot({ path: path.join(proofDir, `${name}.failed.png`) }).catch(() => undefined);
}

const sheet = (page, name) => page.getByRole('dialog', { name });
const machine = (page, name) => page.getByRole('region', { name, exact: true });
/** In the list and on the map the name is followed by how the machine is; other links on the page say only the name. */
const row = (page, name) => page.getByRole('link', { name: new RegExp(`^${name}[ ,]`) });

async function openAccountForm(page) {
  await page.getByRole('button', { name: 'More for this list' }).first().click();
  await page.getByRole('menuitem', { name: 'Cloud accounts' }).click();
  const accounts = sheet(page, 'Cloud accounts');
  const add = accounts.getByRole('button', { name: 'Connect an account' });
  await add.waitFor({ timeout: 10_000 }).then(() => add.click(), () => undefined);
  await accounts.getByRole('combobox', { name: 'Provider' }).click();
  await page.getByRole('option', { name: 'Modal' }).click();
  return accounts;
}

const LOCAL_MODEL = (name, displayName) => ({
  name, displayName, ApiKey: '', provider: 'ollama', adapter: 'openai', baseUrl: 'http://127.0.0.1:11434/v1',
});

/** What a FLUJO has before it is connected: AI models that need no key, and an app that is switched off. */
async function seed(instance, models, tools) {
  for (const model of models) {
    const answer = await call(instance.port, '/api/model', { method: 'POST', headers: OWNER_WRITE, body: JSON.stringify(model) });
    check(`${instance.name} has the model ${model.displayName}`, answer.status === 201, `${answer.status} ${answer.text.slice(0, 160)}`);
  }
  for (const tool of tools) {
    const answer = await call(instance.port, '/api/mcp/servers', { method: 'POST', headers: OWNER_WRITE, body: JSON.stringify(tool) });
    check(`${instance.name} has the app ${tool.name}`, answer.status >= 200 && answer.status < 300, `${answer.status} ${answer.text.slice(0, 160)}`);
  }
}

async function shot(page, name) {
  await page.mouse.move(8, 8).catch(() => undefined);
  await page.waitForTimeout(500);
  const file = path.join(proofDir, `${name}.png`);
  await page.screenshot({ path: file });
  log(`saved ${file}`);
}

async function openMachines(browser, instance, viewport) {
  const phone = viewport === PHONE;
  const context = await browser.newContext({ viewport, locale: 'en-US', deviceScaleFactor: phone ? 3 : 1, isMobile: phone, hasTouch: phone, colorScheme: look });
  const page = await context.newPage();
  await gotoWithRetry(page, `${instance.baseUrl}/fleet`, log);
  await settle(page, log);
  await page.getByRole('heading', { name: 'Machines', level: 1 }).waitFor({ timeout: WAIT });
  return { context, page };
}

async function addMachine(page, way) {
  const waysOnThePage = page.getByRole('list', { name: 'Add a machine' });
  const add = page.getByRole('button', { name: 'Add a machine' }).first();
  await add.or(waysOnThePage).first().waitFor({ timeout: WAIT });
  const isAlone = await waysOnThePage.isVisible();
  if (!isAlone) await add.click();
  await (isAlone ? waysOnThePage : sheet(page, 'Add a machine')).getByRole('button', { name: way }).click();
  return sheet(page, way);
}

async function makeInvite(page) {
  const invite = await addMachine(page, 'Invite another computer');
  const link = invite.getByRole('textbox', { name: 'Invite link' });
  await link.waitFor({ timeout: WAIT });
  return { invite, link: await link.inputValue() };
}

async function closeDialog(page) {
  await page.keyboard.press('Escape');
  await page.getByRole('dialog').waitFor({ state: 'detached', timeout: 10_000 }).catch(() => undefined);
}

async function choose(page, name, item) {
  await page.getByRole('button', { name: `More for ${name}` }).click();
  await page.getByRole('menuitem', { name: item, exact: true }).click();
}

const shows = (locator) => locator.waitFor({ timeout: WAIT }).then(() => true, () => false);
/** Text inside a line has no size of its own: the box around it is the one that can cut it off. */
const isNotCutOff = (element) => element.evaluate((shown) => {
  let box = shown;
  while (box.clientWidth === 0 && box.parentElement) box = box.parentElement;
  return box.scrollWidth <= box.clientWidth + 1 && box.scrollHeight <= box.clientHeight + 1;
});

async function connect(page, browser, b) {
  const own = await makeInvite(page);
  check('A makes an invitation on the page', own.link.length > 20);
  check('it says that this computer has no address yet, instead of waiting', await shows(own.invite.getByText('This link does not find this computer yet'))
    && await own.invite.getByText('Waiting for the other computer…').count() === 0);
  await shot(page, '03-invite-desktop');
  await own.invite.getByRole('button', { name: 'Other ways: Tailscale or a tunnel' }).click();
  check('the other ways lead to how others reach this computer', await shows(machine(page, 'This computer').getByRole('switch', { name: 'Over Tailscale' })));
  await shot(page, '03b-other-ways-desktop');

  const onB = await openMachines(browser, b, DESKTOP);
  const invitation = await makeInvite(onB.page);
  check('B makes an invitation on its page', invitation.link.length > 20);
  await onB.context.close();

  const paste = await addMachine(page, 'Paste an invitation');
  await paste.getByRole('textbox', { name: 'Invite link' }).fill(invitation.link);
  const match = paste.getByRole('button', { name: 'They match: connect' });
  check('A shows B\'s four words before it connects', await shows(match));
  await paste.getByRole('textbox', { name: 'Name (optional)' }).fill(B_NAME);
  await shot(page, '04-paste-desktop');
  await match.click();
  check('A connects with B through the page and opens it', await shows(machine(page, B_NAME)));
  await shot(page, '05-connected-desktop');
}

async function mapShowsBoth(page) {
  await page.getByRole('tab', { name: 'Map' }).click();
  await row(page, B_NAME).waitFor({ timeout: WAIT });
  await page.waitForTimeout(1500);
  await shot(page, '06-map-desktop');
  await page.getByRole('tab', { name: 'List' }).click();
}

async function opensB(context, page, a, b) {
  const popupPromise = context.waitForEvent('page', { timeout: WAIT });
  await machine(page, B_NAME).getByRole('button', { name: 'Open', exact: true }).click();
  const popup = await popupPromise;
  await popup.waitForURL((url) => url.href !== 'about:blank', { timeout: WAIT });
  await popup.waitForLoadState('load', { timeout: WAIT });
  await settle(popup, log).catch((error) => log(`! the opened FLUJO: ${error.message}`));
  await popup.waitForTimeout(2500);
  const viewUrl = new URL(popup.url());
  check('A opens B in a new window, through the view', viewUrl.port !== String(b.port) && viewUrl.port !== String(a.port), viewUrl.host);
  check('the opened window shows B\'s FLUJO, not "needs a fresh link"', await popup.getByText('This window needs a fresh link').count() === 0, popup.url());
  await popup.screenshot({ path: path.join(proofDir, '08-open-view-desktop.png') });
  await popup.close();
}

async function usesThingsOfB(page) {
  await machine(page, B_NAME).getByRole('button', { name: 'Use here…' }).click();
  const use = sheet(page, `Use ${B_NAME}’s things here`);
  for (const [name, what] of [['Qwen 3.5 Coder (local)', 'AI model'], ['notes', 'app']]) {
    const button = use.getByRole('button', { name: `Use ${name} here` });
    check(`A sees the ${what} B shares`, await shows(button));
    if (name !== 'notes') await shot(page, '09-use-here-desktop');
    await button.click().catch(() => undefined);
    check(`A uses B's ${what} here`, await shows(use.getByText(new RegExp(`^Used here as .${name.slice(0, 5)}`)).first()));
  }
  await shot(page, '09b-use-here-added-desktop');
  await closeDialog(page);
}

async function appFollowsTheMachineName(context, a) {
  const findApp = async (matches) => {
    const { json } = await call(a.port, '/api/mcp/servers');
    return Array.isArray(json) ? json.find(matches) : undefined;
  };
  const usedTool = await findApp((config) => config?.shownName === `notes · ${B_NAME}`);
  const savedToolName = usedTool?.name;
  const machineOfB = /\/machines\/([^/]+)\//.exec(usedTool?.serverUrl ?? '')?.[1] ?? '';
  const rename = (name) => call(a.port, `/api/fleet/links/${machineOfB}`, { method: 'PATCH', headers: OWNER_WRITE, body: JSON.stringify({ name }) });
  check('the app has a distinct saved key without an English “on”', typeof savedToolName === 'string' && !savedToolName.includes('-on-'), savedToolName);

  const renamed = await rename(LONG_B_NAME);
  check('A gives B a long German name', renamed.status === 200, `${renamed.status} ${renamed.text.slice(0, 160)}`);
  const shownToolName = `notes · ${LONG_B_NAME}`;
  const renamedTool = await findApp((config) => config?.name === savedToolName);
  check('the app name follows the current machine name', renamedTool?.shownName === shownToolName, renamedTool?.shownName);

  const appsPage = await context.newPage();
  try {
    await gotoWithRetry(appsPage, `${a.baseUrl}/mcp`, log);
    await settle(appsPage, log);
    const heading = appsPage.getByText(shownToolName, { exact: true }).first();
    check('Apps shows the full current machine name without cutting it off', await shows(heading) && await isNotCutOff(heading));
    await shot(appsPage, '09c-app-current-machine-name');

    await gotoWithRetry(appsPage, `${a.baseUrl}/chat`, log);
    await settle(appsPage, log);
    const setup = await openSetup(appsPage);
    await setup.getByRole('button', { name: /^Apps and tools/ }).click();
    const nameInSetup = setup.getByText(shownToolName).first();
    check('the setup of a chat shows the full current machine name without cutting it off', await shows(nameInSetup) && await isNotCutOff(nameInSetup));
    await shot(appsPage, '09d-chat-setup-current-machine-name');

    const custom = await call(a.port, `/api/mcp/servers/${encodeURIComponent(savedToolName ?? '')}`, {
      method: 'PUT', headers: OWNER_WRITE, body: JSON.stringify({ name: CUSTOM_TOOL_NAME }),
    });
    check('A gives the app its own name', custom.status === 200, `${custom.status} ${custom.text.slice(0, 160)}`);
    await rename('Anderer Rechner im Arbeitszimmer');
    const customTool = await findApp((config) => config?.name === CUSTOM_TOOL_NAME);
    check('the name A gave the app stays when B is renamed again', customTool?.name === CUSTOM_TOOL_NAME && !customTool.shownName, customTool?.shownName ?? customTool?.name);
  } finally {
    await appsPage.close();
    await rename(B_NAME).catch(() => undefined);
  }
}

async function copiesToB(page) {
  const models = (count) => machine(page, B_NAME).getByRole('button', { name: `AI models (${count})` });
  check('B\'s details list what B has', await shows(models(3)));
  await choose(page, B_NAME, 'Copy to it');
  const copy = sheet(page, `Copy to ${B_NAME}`);
  await copy.getByRole('button', { name: /^AI models/ }).click({ timeout: WAIT });
  await copy.getByRole('checkbox', { name: /Mistral Small \(local\)/ }).check({ timeout: WAIT });
  await copy.getByRole('button', { name: 'Copy 1 item' }).click();
  check('A copies an AI model to B, and B answers for each thing', await shows(copy.getByText('Copied').first()));
  await shot(page, '10-copy-desktop');
  await copy.getByRole('button', { name: 'Done' }).click();
  check('B\'s details count the new AI model right after the copy', await shows(models(4)));
}

async function narrowsWhatBMayDo(page) {
  const { details, mayDo } = { details: machine(page, B_NAME), mayDo: `What ${B_NAME} may do here` };
  await details.getByRole('button', { name: 'Change' }).first().click();
  const logins = sheet(page, mayDo).getByRole('switch', { name: 'Copy logins' });
  await logins.uncheck({ timeout: WAIT });
  await shot(page, '07c-may-do-desktop');
  await closeDialog(page);
  const summary = await details.getByRole('region', { name: 'What it may do here' }).innerText().catch(() => details.innerText());
  check('A narrows what B may do on A, and the details say so', !summary.includes('Copy logins') && summary.includes('Open it in a browser'), summary.replace(/\s+/g, ' ').slice(0, 200));
}

async function listsAddresses(page, b) {
  const details = machine(page, B_NAME);
  await details.getByRole('button', { name: 'How this computer reaches it' }).click();
  check('B\'s details list B\'s address', await shows(details.getByText(`127.0.0.1:${b.port}`, { exact: false }).first()));
  await shot(page, '07d-addresses-desktop');
}

async function startsATeamOnB(page) {
  await choose(page, B_NAME, 'Start a team');
  const team = sheet(page, `Start a team on ${B_NAME}`);
  await team.getByRole('textbox', { name: 'What should the team achieve?' }).fill(TEAM_GOAL, { timeout: WAIT });
  const pickers = team.getByRole('combobox', { name: /^AI\b/ });
  const offered = [];
  for (let index = 0; index < await pickers.count(); index += 1) {
    const listbox = page.getByRole('listbox');
    await pickers.nth(index).click();
    await listbox.getByRole('option', { name: STAND_IN }).waitFor({ timeout: WAIT });
    if (index === 0) offered.push(...await listbox.getByRole('option').allInnerTexts());
    await listbox.getByRole('option', { name: STAND_IN }).click();
    await listbox.waitFor({ state: 'detached', timeout: 10_000 }).catch(() => undefined);
  }
  check('the team form lists the AIs B has', offered.includes('Qwen 3.5 Coder (local)') && offered.includes(STAND_IN), offered.join(', '));
  await shot(page, '07e-start-team-desktop');
  await team.getByRole('button', { name: 'Start the team' }).click();
  const pause = page.getByRole('button', { name: 'Pause', exact: true });
  const isStarted = await shows(pause);
  check('A starts a team on B from the page, and it opens', isStarted, isStarted ? '' : (await team.getByRole('alert').allInnerTexts().catch(() => [])).join(' ').slice(0, 200));
  if (!isStarted) { await closeDialog(page); return; }
  await shot(page, '07f-team-started-desktop');
  await page.getByRole('button', { name: 'More options' }).click();
  await page.getByRole('menuitem', { name: 'Stop', exact: true }).click();
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  check('A stops the team on B through B', await shows(page.getByText('Stopped', { exact: true }).first()));
}

async function desktopProof(browser, a, b) {
  const { context, page } = await openMachines(browser, a, DESKTOP);
  try {
    check('with one computer the page says what to do next', await shows(page.getByText(ALONE)));
    await shot(page, '01-alone-desktop');
    await connect(page, browser, b);
    await mapShowsBoth(page);
    await row(page, B_NAME).click();
    await shot(page, '07-details-desktop');
    await opensB(context, page, a, b);
    await copiesToB(page);
    await usesThingsOfB(page);
    await appFollowsTheMachineName(context, a);
    await narrowsWhatBMayDo(page);
    await listsAddresses(page, b);
    await startsATeamOnB(page);

    const accounts = await openAccountForm(page);
    if (hasModalLogin) check('the cloud accounts offer the Modal login found on this computer (not used)', await shows(accounts.getByRole('button', { name: 'Use it' })));
    await shot(page, '11-accounts-modal-desktop');
    await closeDialog(page);

    await row(page, 'This computer').click();
    const happened = machine(page, 'This computer').getByText('What happened', { exact: true });
    check('this computer says what happened', await shows(happened));
    await happened.scrollIntoViewIfNeeded();
    await shot(page, '12-what-happened-desktop');
  } catch (error) {
    await shootFailure(page, 'desktop');
    throw error;
  } finally {
    await context.close();
  }
}

async function phoneProof(browser, a) {
  const { context, page } = await openMachines(browser, a, PHONE);
  try {
    await row(page, B_NAME).waitFor({ timeout: WAIT });
    await shot(page, '13-list-phone');
    await page.getByRole('tab', { name: 'Map' }).click();
    await page.waitForTimeout(1500);
    await shot(page, '13b-map-phone');
    await page.getByRole('tab', { name: 'List' }).click();
    await row(page, B_NAME).click();
    await machine(page, B_NAME).waitFor({ timeout: WAIT });
    await shot(page, '14-details-phone');
    await page.getByRole('button', { name: 'Back' }).first().click();
    check('Back leads to the list again', await shows(row(page, B_NAME)));

    const { invite } = await makeInvite(page);
    await shot(page, '15-invite-phone');
    await invite.getByRole('button', { name: 'Back' }).click();
    await sheet(page, 'Add a machine').getByRole('button', { name: 'Paste an invitation' }).click();
    await sheet(page, 'Paste an invitation').getByRole('textbox', { name: 'Invite link' }).waitFor({ timeout: WAIT });
    await shot(page, '16-paste-phone');
    await closeDialog(page);

    const accounts = await openAccountForm(page);
    if (hasModalLogin) await shows(accounts.getByRole('button', { name: 'Use it' }));
    await shot(page, '17-accounts-modal-phone');
  } catch (error) {
    await shootFailure(page, 'phone');
    throw error;
  } finally {
    await context.close();
  }
}

async function emptyPhone(browser, a) {
  const { context, page } = await openMachines(browser, a, PHONE);
  try {
    await page.getByText(ALONE).waitFor({ timeout: WAIT });
    await shot(page, '02-alone-phone');
  } finally {
    await context.close();
  }
}

async function main() {
  await mkdir(proofDir, { recursive: true });
  const sealSecret = newSealSecret();
  const instances = [];
  let browser;
  let standIn;
  try {
    standIn = await startStubModel();
    instances.push(await startInstance('a', { mode, proofDir, sealSecret }));
    instances.push(await startInstance('b', { mode, proofDir, sealSecret, extraEnv: (port) => ({ FLUJO_FLEET_PUBLIC_URL: `http://127.0.0.1:${port}` }) }));
    const [a, b] = instances;
    await Promise.all([waitReady(a, readyMs), waitReady(b, readyMs)]);
    await seed(b, [
      LOCAL_MODEL('qwen3.5-coder', 'Qwen 3.5 Coder (local)'),
      LOCAL_MODEL('llama3.3', 'Llama 3.3 (local)'),
      { ...LOCAL_MODEL(STUB_MODEL_ID, STAND_IN), baseUrl: standIn.url },
    ], [{
      name: 'notes', transport: 'stdio', command: 'node', args: ['notes-server.js'], disabled: true, rootPath: '', env: {}, _buildCommand: '', _installCommand: '',
    }]);
    await seed(a, [LOCAL_MODEL('mistral-small', 'Mistral Small (local)')], []);
    browser = await loadChromium();
    await emptyPhone(browser, a);
    await desktopProof(browser, a, b);
    await phoneProof(browser, a);
    if (keep) {
      stopOnSignal(instances);
      console.log(`\nKept running and linked: A at ${a.baseUrl}/fleet, B at ${b.baseUrl}/fleet. Press Ctrl+C to stop both.`);
      await browser.close();
      browser = undefined;
      await new Promise(() => {});
    }
  } catch (error) {
    check('the proof ran to the end', false, error instanceof Error ? error.message.split('\n')[0] : String(error));
  } finally {
    await browser?.close().catch(() => undefined);
    await Promise.all(instances.map((instance) => stopInstance(instance).catch((error) => log(`! could not fully stop ${instance.name}: ${error.message}`))));
    await standIn?.close().catch((error) => log(`! could not stop the stand-in AI: ${error.message}`));
  }
  const failed = results.filter((result) => !result.ok);
  await writeFile(path.join(proofDir, 'results.json'), `${JSON.stringify({ mode, at: new Date().toISOString(), results }, null, 2)}\n`);
  console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
  process.exitCode = failed.length === 0 && results.length > 0 ? 0 : 1;
}

await main();
