#!/usr/bin/env node
// Real proof of the Fleet page (#1888, #1894): starts two throwaway FLUJOs from this checkout, gives the second one a
// few AI models and a tool server, links them through the page in a real browser (an invite made on B, pasted on A)
// and photographs what a person sees on a desktop (1440×900) and a phone (390×844): the empty start, the invite and
// link dialogs, the map with B, B's panel with what it has, the FLUJO B opened from A, "Use here", an app whose
// shown name follows B without being cut off, a copy, the accounts dialog with the Modal login found on this computer
// (never used) and the activity list. A has no address
// of its own (no FLUJO_FLEET_PUBLIC_URL, home network off), so its invite shows how to give it one; B's panel also
// shows what B may do on A (changed and saved for real), B's addresses, and a team started on B from the "Start a team"
// form with B's AIs (a free local stand-in AI this script starts), shown on the map and stopped again. Both FLUJOs
// and the stand-in AI are stopped and their data folders removed at the end, whatever happened.
//
//   node scripts/fleet-ui-real.mjs --out <folder> [--mode start|dev] [--ready-minutes 15] [--keep]
//
// `--mode start` (the default) needs a production build of this checkout. Keep the pictures outside the repository.
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { closeSharingNoticeWhenShown, gotoWithRetry, loadChromium, settle } from './flujo-drive.mjs';
import { OWNER_WRITE, call, newSealSecret, startInstance, stopInstance, stopOnSignal, waitReady } from './fleet-instances.mjs';
import { STUB_MODEL_ID, startStubModel } from './first-journey/stub-model.mjs';

function option(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? fallback : process.argv[index + 1];
}

const out = option('out');
if (!out) {
  console.error('Usage: node scripts/fleet-ui-real.mjs --out <folder> [--mode start|dev] [--ready-minutes 15] [--keep]');
  process.exit(1);
}
const proofDir = path.resolve(out);
const mode = option('mode', 'start');
const readyMs = Number(option('ready-minutes', '15')) * 60_000;
const keep = process.argv.includes('--keep');
const WAIT = 180_000;
const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const LIST = 'Machines, swarms and agents';
const B_NAME = 'Machine B';
const LONG_B_NAME = 'Rechner im Arbeitszimmer mit sehr langem Namen';
const CUSTOM_TOOL_NAME = 'notes-for-me';
const STAND_IN = 'Stand-in AI (local)';
const TEAM_GOAL = 'Tidy the notes folder and write a short index';
const log = (line) => console.log(line);

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
  return Boolean(ok);
}

/** Something worth knowing that is not this page's to fix (a route another part of the epic still adds). */
function note(name, detail) {
  results.push({ name, ok: true, note: true, detail });
  console.log(`NOTE  ${name}  (${detail})`);
}

async function shootFailure(page, name) {
  await page.screenshot({ path: path.join(proofDir, `${name}.failed.png`) }).catch(() => undefined);
}

async function openAccountForm(page) {
  await page.getByRole('button', { name: 'Cloud accounts' }).click();
  const accounts = page.getByRole('dialog', { name: 'Cloud accounts' });
  await accounts.waitFor({ timeout: WAIT });
  const add = accounts.getByRole('button', { name: 'Link an account' });
  if (await add.count()) await add.click();
  await accounts.getByRole('button', { name: 'Modal', exact: true }).click();
  return accounts;
}

const LOCAL_MODEL = (name, displayName) => ({
  name, displayName, ApiKey: '', provider: 'ollama', adapter: 'openai', baseUrl: 'http://127.0.0.1:11434/v1',
});

/** What a FLUJO has before it is linked: models that need no key, and a tool server that is switched off. */
async function seed(instance, models, tools) {
  for (const model of models) {
    const answer = await call(instance.port, '/api/model', { method: 'POST', headers: OWNER_WRITE, body: JSON.stringify(model) });
    check(`${instance.name} has the model ${model.displayName}`, answer.status === 201, `${answer.status} ${answer.text.slice(0, 160)}`);
  }
  for (const tool of tools) {
    const answer = await call(instance.port, '/api/mcp/servers', { method: 'POST', headers: OWNER_WRITE, body: JSON.stringify(tool) });
    check(`${instance.name} has the tool server ${tool.name}`, answer.status >= 200 && answer.status < 300, `${answer.status} ${answer.text.slice(0, 160)}`);
  }
}

async function shot(page, name) {
  await page.mouse.move(8, 8).catch(() => undefined);
  await page.waitForTimeout(500);
  const file = path.join(proofDir, `${name}.png`);
  await page.screenshot({ path: file });
  log(`saved ${file}`);
}

async function openFleet(browser, instance, viewport) {
  const phone = viewport === PHONE;
  const context = await browser.newContext({ viewport, locale: 'en-US', deviceScaleFactor: phone ? 3 : 1, isMobile: phone, hasTouch: phone, colorScheme: 'dark' });
  const page = await context.newPage();
  await closeSharingNoticeWhenShown(page);
  await gotoWithRetry(page, `${instance.baseUrl}/fleet`, log);
  await settle(page, log);
  await page.getByTestId('fleet-page').waitFor({ timeout: WAIT });
  return { context, page };
}

const dialog = (page) => page.getByRole('dialog').last();

async function makeInvite(page) {
  await page.getByRole('button', { name: 'Add a machine' }).first().click();
  const box = dialog(page).getByRole('textbox', { name: 'Invite link' });
  await box.waitFor({ timeout: WAIT });
  await page.waitForFunction(() => {
    const input = [...document.querySelectorAll('input, textarea')].find((element) => element.getAttribute('aria-label') === 'Invite link' || element.labels?.[0]?.textContent?.includes('Invite link'));
    return Boolean(input && input.value.length > 20);
  }, null, { timeout: WAIT }).catch(() => undefined);
  return box.inputValue();
}

async function closeDialog(page) {
  await page.keyboard.press('Escape');
  await dialog(page).waitFor({ state: 'detached', timeout: 10_000 }).catch(() => undefined);
}

async function desktopProof(browser, a, b) {
  const { context, page } = await openFleet(browser, a, DESKTOP);
  try {
    await page.getByText('Your FLUJO, everywhere.').waitFor({ timeout: WAIT });
    await page.waitForTimeout(1200);
    await shot(page, '01-empty-desktop');

    const ownInvite = await makeInvite(page);
    check('A makes an invite on the page', ownInvite.length > 20);
    await page.waitForTimeout(800);
    await shot(page, '03-invite-desktop');
    const noAddress = await dialog(page).getByTestId('fleet-invite-no-address').isVisible().catch(() => false);
    const waiting = await dialog(page).getByText('Waiting for the other FLUJO…').count();
    check('A\'s invite says it has no address yet instead of waiting', noAddress && waiting === 0);
    await dialog(page).getByRole('button', { name: 'Other ways: Tailscale or a tunnel' }).click();
    const thisPanel = page.getByTestId('fleet-machine-panel');
    const reachShown = await thisPanel.getByText('How other FLUJOs reach this one').first().waitFor({ timeout: WAIT }).then(() => true, () => false);
    check('Other ways opens this FLUJO\'s reach settings', reachShown);
    await page.waitForTimeout(1200);
    await shot(page, '03b-other-ways-desktop');
    await thisPanel.getByRole('button', { name: 'Close' }).click().catch(() => undefined);

    const onB = await openFleet(browser, b, DESKTOP);
    const invite = await makeInvite(onB.page);
    check('B makes an invite on its page', invite.length > 20);
    await onB.context.close();

    await page.getByRole('button', { name: 'Add a machine' }).first().click();
    await dialog(page).getByRole('tab', { name: 'Link another FLUJO' }).click();
    await dialog(page).getByRole('textbox', { name: 'Invite link' }).fill(invite);
    const linkButton = dialog(page).getByRole('button', { name: /^(Yes, they match: link|Link)$/ });
    await linkButton.waitFor({ timeout: WAIT });
    const preview = await dialog(page).getByRole('button', { name: 'Yes, they match: link' }).waitFor({ timeout: 30_000 }).then(() => true, () => false);
    if (preview) check('A shows B\'s four words before linking', true, 'from the link preview');
    else note('A shows B\'s four words right after linking', 'POST /api/fleet/links/preview is not there yet');
    await dialog(page).getByRole('textbox', { name: 'Name (optional)' }).fill(B_NAME);
    await page.waitForTimeout(600);
    await shot(page, '04-link-desktop');
    await linkButton.click();
    await dialog(page).getByText(`${B_NAME} joined your fleet!`).waitFor({ timeout: WAIT });
    await page.waitForTimeout(1500);
    await shot(page, '05-joined-desktop');
    check('A links with B through the page', true);
    await dialog(page).getByRole('button', { name: 'See it on the map' }).click();
    await page.getByRole('dialog').waitFor({ state: 'detached', timeout: 10_000 }).catch(() => undefined);

    const entry = page.getByRole('navigation', { name: LIST }).getByRole('button', { name: B_NAME, exact: true });
    await entry.waitFor({ timeout: WAIT });
    await page.waitForTimeout(2000);
    await page.getByTestId('fleet-machine-panel').getByRole('button', { name: 'Close' }).click().catch(() => undefined);
    await page.getByRole('button', { name: 'Show everything' }).click().catch(() => undefined);
    await page.waitForTimeout(2500);
    await shot(page, '06-map-desktop');

    await entry.click();
    const panel = page.getByTestId('fleet-machine-panel');
    await panel.waitFor({ timeout: WAIT });
    const hasModel = await panel.getByText('Qwen 3.5 Coder (local)').first().waitFor({ timeout: WAIT }).then(() => true, () => false);
    check('B\'s panel lists what B has', hasModel);
    await page.waitForTimeout(800);
    await shot(page, '07-panel-desktop');
    await panel.getByText('Qwen 3.5 Coder (local)').first().scrollIntoViewIfNeeded().catch(() => undefined);
    await shot(page, '07b-panel-resources-desktop');

    const popupPromise = context.waitForEvent('page', { timeout: WAIT });
    await panel.getByRole('button', { name: `Open ${B_NAME}` }).click();
    const popup = await popupPromise;
    await popup.waitForURL((url) => url.href !== 'about:blank', { timeout: WAIT });
    await popup.waitForLoadState('load', { timeout: WAIT });
    await settle(popup, log).catch((error) => log(`! the opened FLUJO: ${error.message}`));
    await popup.waitForTimeout(2500);
    const viewUrl = new URL(popup.url());
    check('A opens B in a new window, through the view', viewUrl.port !== String(b.port) && viewUrl.port !== String(a.port), viewUrl.host);
    const refused = await popup.getByText('This window needs a fresh link').count();
    check('the opened window shows B\'s FLUJO, not "needs a fresh link"', refused === 0, popup.url());
    await popup.screenshot({ path: path.join(proofDir, '08-open-view-desktop.png') });
    log(`saved ${path.join(proofDir, '08-open-view-desktop.png')}`);
    await popup.close();

    await panel.getByRole('button', { name: 'Use here…' }).click();
    const use = page.getByTestId('fleet-use-dialog');
    await use.waitFor({ timeout: WAIT });
    const useButton = use.getByRole('button', { name: 'Use Qwen 3.5 Coder (local) here' });
    const useToolButton = use.getByRole('button', { name: 'Use notes here' });
    const offered = await useButton.waitFor({ timeout: WAIT }).then(() => true, () => false);
    const toolOffered = await useToolButton.waitFor({ timeout: WAIT }).then(() => true, () => false);
    check('A sees what B shares', offered && toolOffered);
    await page.waitForTimeout(600);
    await shot(page, '09-use-here-desktop');
    if (offered) {
      await useButton.click();
      const added = await use.getByText(/Added here as|Brought up to date/).waitFor({ timeout: WAIT }).then(() => true, () => false);
      check('A uses B\'s model here', added);
    }
    if (toolOffered) {
      await useToolButton.click();
      const added = await use.getByText(/Added here as|Brought up to date/).last().waitFor({ timeout: WAIT }).then(() => true, () => false);
      check('A uses B\'s app here', added);
    }
    await shot(page, '09b-use-here-added-desktop');
    await closeDialog(page);

    const configs = await call(a.port, '/api/mcp/servers');
    const usedTool = Array.isArray(configs.json)
      ? configs.json.find(config => config?.shownName === `notes · ${B_NAME}`)
      : undefined;
    const savedToolName = usedTool?.name;
    const machineOfB = /\/machines\/([^/]+)\//.exec(usedTool?.serverUrl ?? '')?.[1] ?? '';
    check('the app has a distinct saved key without an English “on”',
      typeof savedToolName === 'string' && !savedToolName.includes('-on-'), savedToolName);

    const rename = await call(a.port, `/api/fleet/links/${machineOfB}`, {
      method: 'PATCH', headers: OWNER_WRITE, body: JSON.stringify({ name: LONG_B_NAME }),
    });
    check('A gives B a long German name', rename.status === 200, `${rename.status} ${rename.text.slice(0, 160)}`);
    const renamedConfigs = await call(a.port, '/api/mcp/servers');
    const renamedTool = Array.isArray(renamedConfigs.json)
      ? renamedConfigs.json.find(config => config?.name === savedToolName)
      : undefined;
    const shownToolName = `notes · ${LONG_B_NAME}`;
    check('the app name follows the current machine name', renamedTool?.shownName === shownToolName,
      renamedTool?.shownName);

    const appsPage = await context.newPage();
    try {
      await closeSharingNoticeWhenShown(appsPage);
      await gotoWithRetry(appsPage, `${a.baseUrl}/mcp`, log);
      await settle(appsPage, log);
      const appHeading = appsPage.getByText(shownToolName, { exact: true }).first();
      const appShown = await appHeading.waitFor({ timeout: WAIT }).then(() => true, () => false);
      const appWraps = appShown && await appHeading.evaluate(element => {
        const style = getComputedStyle(element);
        return style.whiteSpace !== 'nowrap' && style.textOverflow !== 'ellipsis';
      });
      check('Apps shows the full current machine name without cutting it off', appShown && appWraps);
      await shot(appsPage, '09c-app-current-machine-name');

      const shownIn = async (dialog, name) => {
        const shown = await dialog.getByText(shownToolName, { exact: false }).first().waitFor({ timeout: WAIT }).then(() => true, () => false);
        await appsPage.waitForTimeout(600);
        await shot(appsPage, name);
        return shown;
      };
      const card = appsPage.getByRole('article', { name: shownToolName });
      await appsPage.getByPlaceholder('Search', { exact: false }).first().fill('arbeitszimmer');
      check('searching for the machine finds its app', await card.waitFor({ timeout: WAIT }).then(() => true, () => false)
        && await appsPage.getByRole('article').count() === 1);
      await card.getByRole('button', { name: `Open ${shownToolName}` }).click();
      check('the app window has the name of the card', await shownIn(appsPage.getByRole('dialog'), '09c2-app-window'));
      await closeDialog(appsPage);
      await card.getByRole('button', { name: 'Delete', exact: false }).first().click();
      check('the delete question has the name of the card', await shownIn(appsPage.getByRole('dialog'), '09c3-app-delete-question'));
      await appsPage.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();

      await gotoWithRetry(appsPage, `${a.baseUrl}/chat`, log);
      await settle(appsPage, log);
      await appsPage.getByRole('button', { name: 'Quick chat', exact: true }).first().click();
      await appsPage.getByRole('button', { name: 'Add app', exact: true }).click();
      const quickName = appsPage.getByText(shownToolName, { exact: true }).first();
      const quickShown = await quickName.waitFor({ timeout: WAIT }).then(() => true, () => false);
      const quickWraps = quickShown && await quickName.evaluate(element => {
        const style = getComputedStyle(element);
        return style.whiteSpace !== 'nowrap' && style.textOverflow !== 'ellipsis';
      });
      check('Quick Chat shows the full current machine name without cutting it off', quickShown && quickWraps);
      await shot(appsPage, '09d-quick-chat-current-machine-name');

      const custom = await call(a.port, `/api/mcp/servers/${encodeURIComponent(savedToolName ?? '')}`, {
        method: 'PUT', headers: OWNER_WRITE, body: JSON.stringify({ name: CUSTOM_TOOL_NAME }),
      });
      check('A gives the app its own name', custom.status === 200, `${custom.status} ${custom.text.slice(0, 160)}`);
      const renameAgain = await call(a.port, `/api/fleet/links/${machineOfB}`, {
        method: 'PATCH', headers: OWNER_WRITE, body: JSON.stringify({ name: 'Anderer Rechner im Arbeitszimmer' }),
      });
      check('A renames B again', renameAgain.status === 200, `${renameAgain.status} ${renameAgain.text.slice(0, 160)}`);
      const customConfigs = await call(a.port, '/api/mcp/servers');
      const customTool = Array.isArray(customConfigs.json)
        ? customConfigs.json.find(config => config?.name === CUSTOM_TOOL_NAME)
        : undefined;
      check('the name A gave the app stays', customTool?.name === CUSTOM_TOOL_NAME && !customTool.shownName,
        customTool?.shownName ?? customTool?.name);
    } finally {
      await appsPage.close();
      await call(a.port, `/api/fleet/links/${machineOfB}`, {
        method: 'PATCH', headers: OWNER_WRITE, body: JSON.stringify({ name: B_NAME }),
      }).catch(() => undefined);
    }

    const modelCount = async () => Number.parseInt((await panel.getByText('AI models', { exact: true }).first().locator('xpath=..').innerText()).trim(), 10);
    const modelsBefore = await modelCount().catch(() => Number.NaN);
    await panel.getByRole('button', { name: 'Copy to it' }).click();
    const copy = page.getByRole('dialog', { name: `Copy to ${B_NAME}` });
    await copy.getByRole('checkbox', { name: /Mistral Small \(local\)/ }).check({ timeout: WAIT });
    await copy.getByRole('button', { name: 'Copy 1 item' }).click();
    const copied = await copy.getByText('Copied').first().waitFor({ timeout: WAIT }).then(() => true, () => false);
    check('A copies a model to B and B answers per item', copied);
    await page.waitForTimeout(600);
    await shot(page, '10-copy-desktop');
    await copy.getByRole('button', { name: 'Done' }).click().catch(() => closeDialog(page));
    await page.getByRole('dialog').waitFor({ state: 'detached', timeout: 10_000 }).catch(() => undefined);
    await shot(page, '10b-copied-message-desktop');
    const counted = await page.waitForFunction(async (before) => {
      const caption = [...document.querySelectorAll('[data-testid="fleet-machine-panel"] *')].find((element) => element.textContent === 'AI models' && element.children.length === 0);
      return Number.parseInt(caption?.parentElement?.textContent ?? '', 10) > before;
    }, modelsBefore, { timeout: 30_000 }).then(() => true, () => false);
    check('B\'s model count goes up right after the copy', counted, `before ${modelsBefore}, now ${await modelCount().catch(() => '?')}`);

    const scopes = panel.getByTestId('fleet-scope-editor');
    await scopes.scrollIntoViewIfNeeded();
    await scopes.getByRole('button', { name: 'Change' }).click();
    await scopes.getByRole('checkbox', { name: /^Copy logins/ }).uncheck();
    await page.waitForTimeout(500);
    await shot(page, '07c-scopes-desktop');
    await scopes.getByRole('button', { name: 'Save' }).click();
    const saved = await page.getByText(`Saved what ${B_NAME} may do here.`).waitFor({ timeout: WAIT }).then(() => true, () => false);
    const summary = await scopes.innerText().catch(() => '');
    check('A narrows what B may do on A, and the panel says so', saved && !summary.includes('Copy logins') && summary.includes('Open it in a browser'), summary.split('\n').slice(1).join(' '));

    const addresses = panel.getByTestId('fleet-machine-addresses');
    const listed = await addresses.waitFor({ timeout: WAIT }).then(() => true, () => false);
    const addressText = listed ? await addresses.innerText() : '';
    check('B\'s panel lists B\'s address and whether it worked', listed && addressText.includes(`127.0.0.1:${b.port}`) && /Works|Not tried yet/.test(addressText), addressText.replace(/\s+/g, ' ').slice(0, 160));
    if (listed) {
      await addresses.scrollIntoViewIfNeeded();
      await addresses.screenshot({ path: path.join(proofDir, '07d-addresses-desktop.png') });
    }

    await panel.getByRole('button', { name: 'Start a team' }).click();
    const team = page.getByRole('dialog', { name: `Start a team on ${B_NAME}` });
    await team.waitFor({ timeout: WAIT });
    await team.getByRole('textbox', { name: 'What should the team achieve?' }).fill(TEAM_GOAL);
    const asked = await team.getByText(`Asking ${B_NAME} which AIs it has…`).waitFor({ state: 'detached', timeout: WAIT }).then(() => true, () => false);
    const unreadable = await team.getByText('Couldn’t ask which AIs it has').count();
    const pickers = team.getByRole('combobox', { name: /^AI\b/ });
    const offeredModels = [];
    for (let index = 0; index < await pickers.count(); index += 1) {
      await pickers.nth(index).click();
      const listbox = page.getByRole('listbox');
      await listbox.waitFor({ timeout: WAIT });
      if (index === 0) offeredModels.push(...await listbox.getByRole('option').allInnerTexts());
      await listbox.getByRole('option', { name: STAND_IN }).click();
      await listbox.waitFor({ state: 'detached', timeout: 10_000 }).catch(() => undefined);
    }
    check('the team form lists the AIs B has for each member', asked && unreadable === 0 && offeredModels.includes('Qwen 3.5 Coder (local)') && offeredModels.includes(STAND_IN), offeredModels.join(', '));
    const ready = await team.getByRole('button', { name: 'Start the team' }).isEnabled();
    check('the team form is ready with a lead, a builder and a reviewer', ready);
    await page.waitForTimeout(500);
    await shot(page, '07e-start-team-desktop');
    await team.getByRole('button', { name: 'Start the team' }).click();
    const swarmPanel = page.getByTestId('fleet-swarm-panel');
    const started = await swarmPanel.waitFor({ timeout: WAIT }).then(() => true, () => false);
    const startProblem = started ? '' : await team.getByRole('alert').allInnerTexts().then((texts) => texts.join(' ').slice(0, 200), () => '');
    check('A starts a team on B from the page, and the map shows it', started, startProblem);
    if (started) {
      await page.waitForTimeout(1500);
      await shot(page, '07f-team-started-desktop');
      await swarmPanel.getByRole('button', { name: 'Stop', exact: true }).click();
      await page.getByRole('dialog', { name: /^Stop / }).getByRole('button', { name: 'Stop', exact: true }).click();
      const stopped = await page.getByText(/ has stopped\.$/).first().waitFor({ timeout: WAIT }).then(() => true, () => false);
      check('A stops the team on B through B', stopped);
      await swarmPanel.getByRole('button', { name: 'Close' }).click().catch(() => undefined);
      await entry.click();
      await panel.waitFor({ timeout: WAIT });
    } else {
      await team.getByRole('button', { name: 'Cancel' }).click().catch(() => undefined);
      await closeDialog(page);
    }

    const accounts = await openAccountForm(page);
    const offer = await accounts.getByRole('button', { name: 'Use it' }).waitFor({ timeout: WAIT }).then(() => true, () => false);
    check('the accounts dialog offers the Modal login found on this computer (not used)', offer);
    await page.waitForTimeout(600);
    await shot(page, '11-accounts-modal-desktop');
    await closeDialog(page);

    await panel.getByRole('button', { name: 'Close' }).click().catch(() => undefined);
    await page.waitForTimeout(800);
    await page.getByTestId('fleet-activity').scrollIntoViewIfNeeded();
    await shot(page, '12-activity-desktop');
    await page.getByTestId('fleet-activity').screenshot({ path: path.join(proofDir, '12b-activity-list.png') });
  } catch (error) {
    await shootFailure(page, 'desktop');
    throw error;
  } finally {
    await context.close();
  }
}

async function phoneProof(browser, a) {
  const { context, page } = await openFleet(browser, a, PHONE);
  try {
    const entry = page.getByRole('navigation', { name: LIST }).getByRole('button', { name: B_NAME, exact: true });
    await entry.waitFor({ timeout: WAIT });
    await page.waitForTimeout(2500);
    await shot(page, '13-map-phone');
    await entry.click();
    const panel = page.getByTestId('fleet-machine-panel');
    await panel.waitFor({ timeout: WAIT });
    await panel.getByText('Qwen 3.5 Coder (local)').first().waitFor({ timeout: WAIT }).catch(() => undefined);
    await page.waitForTimeout(1000);
    await shot(page, '14-panel-phone');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(800);

    await page.getByRole('button', { name: 'Add a machine' }).first().click();
    await dialog(page).getByRole('textbox', { name: 'Invite link' }).waitFor({ timeout: WAIT });
    await page.waitForTimeout(1200);
    await shot(page, '15-invite-phone');
    await dialog(page).getByRole('tab', { name: /Link/ }).click();
    await page.waitForTimeout(800);
    await shot(page, '16-link-phone');
    await closeDialog(page);

    const accounts = await openAccountForm(page);
    await accounts.getByRole('button', { name: 'Use it' }).waitFor({ timeout: WAIT }).catch(() => undefined);
    await page.waitForTimeout(600);
    await shot(page, '17-accounts-modal-phone');
    await closeDialog(page);

    await page.getByTestId('fleet-activity').scrollIntoViewIfNeeded();
    await page.waitForTimeout(600);
    await shot(page, '18-activity-phone');
  } catch (error) {
    await shootFailure(page, 'phone');
    throw error;
  } finally {
    await context.close();
  }
}

async function emptyPhone(browser, a) {
  const { context, page } = await openFleet(browser, a, PHONE);
  try {
    await page.getByText('Your FLUJO, everywhere.').waitFor({ timeout: WAIT });
    await page.waitForTimeout(1200);
    await shot(page, '02-empty-phone');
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
