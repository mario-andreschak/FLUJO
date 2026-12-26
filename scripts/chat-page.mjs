// What a person does in a chat, for every script that drives a real FLUJO.

const WAIT = 180_000;

export const visible = (locator) => locator.filter({ visible: true }).first();

export const messageBox = (page) => visible(page.getByRole('textbox', { name: 'Message', exact: true }));

export async function sendMessage(page, text) {
  await messageBox(page).fill(text);
  await visible(page.getByRole('button', { name: 'Send', exact: true })).click({ timeout: WAIT });
}

/** Everything that waits for the person, or only what asks in these words. */
export const question = (page, name) => visible(page.getByRole('region', { name }).and(page.locator('[data-asks]')));

/** Opens "Setup of this chat". It closes with Escape. */
export async function openSetup(page) {
  await visible(page.getByRole('button', { name: /^Who answers: / })).click({ timeout: WAIT });
  await visible(page.getByRole('button', { name: 'Whole setup' })).click({ timeout: WAIT });
  const sheet = visible(page.getByRole('dialog', { name: 'Setup of this chat' }));
  await sheet.waitFor({ timeout: WAIT });
  return sheet;
}

/** "Ask first", "Ask when it matters" or "Don’t ask". */
export async function chooseHowMuchItMayDo(page, level) {
  const sheet = await openSetup(page);
  await sheet.getByRole('radio', { name: new RegExp(`^${level}`) }).click({ timeout: WAIT });
  await page.keyboard.press('Escape');
  await sheet.waitFor({ state: 'detached', timeout: WAIT });
}

/** Opens the panel with everything that belongs to the chat at one of its parts, such as "Steps". */
export async function openDetails(page, part) {
  const tab = visible(page.getByRole('tab', { name: part, exact: true }));
  if (!await tab.isVisible()) await visible(page.getByRole('button', { name: 'Details', exact: true })).click({ timeout: WAIT });
  await tab.click({ timeout: WAIT });
  return visible(page.getByRole('tabpanel', { name: part, exact: true }));
}

/** The panel "Details", whatever is open in it. */
export const detailsPanel = (page) => visible(page.getByRole('complementary', { name: 'Details', exact: true }));

export async function closeDetails(page) {
  await detailsPanel(page).getByRole('button', { name: 'Close details' }).click({ timeout: WAIT });
}

/** Opens everything about a team or a workflow from its line in the talk, such as "Workflow: Three checks". */
export async function showEverything(page, name) {
  const line = page.getByRole('button', { name }).filter({ visible: true }).last();
  await line.waitFor({ timeout: WAIT });
  if (await line.getAttribute('aria-expanded') !== 'true') await line.click();
  await page.getByRole('button', { name: 'Show everything' }).filter({ visible: true }).last().click({ timeout: WAIT });
  return detailsPanel(page);
}

/** From "Who should answer?" on Start to the form for an AI with an address of its own. */
export async function connectByAddress(page) {
  const who = page.getByRole('region', { name: 'Who should answer?' });
  if (!await who.isVisible()) await visible(page.getByRole('button', { name: /^Who answers: / })).click({ timeout: WAIT });
  const another = who.getByRole('listitem').filter({ hasText: 'Another AI' }).getByRole('button', { name: 'Connect', exact: true });
  await another.or(who.getByRole('button', { name: 'All ways', exact: true })).click({ timeout: WAIT });
  await visible(page.getByRole('link', { name: 'Another provider or address' })).click({ timeout: WAIT });
  await visible(page.getByRole('dialog', { name: 'Add an AI' })).waitFor({ timeout: WAIT });
}
