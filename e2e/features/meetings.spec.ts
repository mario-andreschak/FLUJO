import { test, expect, type Page } from '@playwright/test';
import { meetingNamed, meetingSetup, memberNamed, newsLine, voiceOf } from '../../__tests__/frontend/chat/meetingFixtures';
import { StandInNetwork, StandInServer } from '../../__tests__/frontend/chat/standInServer';
import { serveChatPage } from '../support/chatStandIn';
import { flujoFor } from '../support/flujo';
import { createInstallation } from '../support/start/installation';
import { cutOff } from './page-checks';

const flujo = flujoFor(test);

const MEMBERS = 40;
const names = ['Johannes Müller-Lüdenscheidt', 'Ana', ...Array.from({ length: MEMBERS - 2 }, (_, index) => `Guest ${index + 3}`)];
const people = names.map((name, index) => memberNamed(name, { status: index < 2 ? 'running' : 'waiting' }));
const turnOf = (name: string) => `turn-${name}`;

function serverWithMeeting() {
  const server = new StandInServer();
  const messages = [
    { id: '1', role: 'user' as const, content: 'Which of the three names fits a small tea shop best?', timestamp: 1000 },
    newsLine('2', { type: 'round:started', round: { number: 1 } }),
    ...Array.from({ length: 60 }, (_, index) => voiceOf(names[index % 3], String(index + 3), `Third Pot. Reason number ${index + 1}: it is short, and nobody else has it.`)),
    newsLine('70', { type: 'participant:error', participantId: 'guest 40', participantName: 'Guest 40', error: 'raw words', errorCode: 'gone' }),
  ];
  server.addChat({ id: 'names', title: 'Tea shop', source: 'meeting', setup: meetingSetup(names), messages });
  server.meetings.set('names', meetingNamed('names', [...people.slice(0, -1), { ...people.at(-1)!, status: 'error' }], {
    status: 'running', phase: 'discussion', moderatorParticipantId: people[1].id,
    activeRound: {
      id: 'round-1', number: 1, phase: 'discussion', status: 'running', snapshotSeq: 1, startedAt: 1,
      eligibleParticipantIds: people.slice(0, -1).map(({ id }) => id),
      participantTurnIds: Object.fromEntries(people.map(({ id, name }) => [id, turnOf(name)])),
    } as never,
  }));
  server.startRun('names');
  return server;
}

/** The first two work on an answer. */
async function letTwoSpeak(page: Page, server: StandInServer) {
  await expect(page.getByText('Third Pot. Reason number 60')).toBeVisible();
  for (const name of names.slice(0, 2)) {
    server.event('names', {
      type: 'subflow:start', depth: 1, laneRun: turnOf(name), laneIndex: 0, laneCount: 1, laneTitle: name, laneConversationId: `chat-of-${name}`,
    } as never);
  }
}

async function open(page: Page, address: string, server = serverWithMeeting()) {
  const served = await serveChatPage(new StandInNetwork(server).api(), createInstallation({ isNew: false }));
  page.once('close', () => { void served.close(); });
  await served.use(page);
  await page.goto(flujo.baseURL + address);
  return server;
}

const panel = (page: Page) => page.getByRole('dialog', { name: 'Meeting' });

test('starts with the keyboard alone, and Back leads to where one was', async ({ page }) => {
  await open(page, '/');
  await page.getByRole('button', { name: /^Who answers/ }).focus();
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: /^Meeting/ }).focus();
  await page.keyboard.press('Enter');
  await expect(panel(page).getByRole('button', { name: /^Take .* out$/ })).toHaveCount(2);

  await panel(page).getByRole('button', { name: 'Add somebody' }).focus();
  await page.keyboard.press('Enter');
  await panel(page).getByRole('checkbox', { name: /^Ida/ }).focus();
  await page.keyboard.press('Space');
  await panel(page).getByRole('button', { name: 'Back' }).focus();
  await page.keyboard.press('Enter');
  await expect(panel(page).getByRole('button', { name: 'Add somebody' })).toBeFocused();
  await expect(panel(page).getByRole('button', { name: /^Take .* out$/ })).toHaveCount(3);

  await panel(page).getByLabel('What it is about').focus();
  await page.keyboard.type('Which name do we take?');
  await panel(page).getByRole('button', { name: 'Start the meeting' }).focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/conversation=/);
  await expect(page.getByText('Which name do we take?').first()).toBeVisible();

  const meeting = page.url();
  if (await page.getByRole('button', { name: /^Open the menu/ }).isVisible()) await page.getByRole('button', { name: /^Open the menu/ }).click();
  await page.getByRole('button', { name: 'New chat', exact: true }).or(page.getByRole('link', { name: 'New chat', exact: true })).click();
  await expect(page).toHaveURL(`${flujo.baseURL}/`);
  await page.goBack();
  await expect(page).toHaveURL(meeting);
  await expect(page.getByText('Which name do we take?').first()).toBeVisible();
});

test('forty take part: who works is named, the others wait their turn, and the person can speak to one of them', async ({ page }) => {
  const server = await open(page, '/chat?conversation=names');
  await letTwoSpeak(page, server);
  const now = page.getByRole('region', { name: 'Who speaks now' });
  await expect(now.getByRole('button')).toHaveCount(2);
  await expect(now).toContainText('Next: Guest 3, Guest 4, Guest 5, and 34 more');
  await page.getByRole('button', { name: 'Everybody' }).click();
  await page.getByRole('button', { name: 'Ana', exact: true }).click();
  await page.getByLabel('Message', { exact: true }).fill('And if the shop is very small?');
  await page.keyboard.press('Enter');
  await expect.poll(() => server.gotText('And if the shop is very small?')).toBe(true);
});

test('the old address of the meetings opens the list with them, and a meeting in it opens', async ({ page }) => {
  await open(page, '/meetings');
  await expect(page.getByText(/^Meetings · 1 of \d+ chats?$/)).toBeInViewport();
  await page.getByRole('link', { name: 'Tea shop' }).or(page.getByRole('button', { name: /^Tea shop/ })).first().click();
  await expect(page).toHaveURL(/conversation=names/);
  await expect(page.getByText('Third Pot. Reason number 60')).toBeVisible();

  await page.goto(`${flujo.baseURL}/meetings`);
  await page.getByRole('link', { name: 'New meeting' }).click();
  await expect(panel(page).getByLabel('What it is about')).toBeFocused();
});

for (const { locale, colorScheme } of [{ locale: 'de-DE', colorScheme: 'light' }, { locale: 'pt-BR', colorScheme: 'dark' }] as const) {
  test(`no text is cut at any width and at 200 % (${locale}, ${colorScheme})`, async ({ browser }, { project }) => {
    const { width, height } = project.use.viewport!;
    for (const viewport of [{ width, height }, { width: Math.max(width / 2, 320), height: height / 2 }]) {
      const context = await browser.newContext({ viewport, locale, colorScheme, reducedMotion: 'reduce' });
      const page = await context.newPage();
      const server = await open(page, '/?meeting=');
      const sheet = page.getByRole('dialog').filter({ has: page.locator('[data-page]') });
      const pages = sheet.locator('[data-page]');
      await expect(pages.first()).toBeVisible();
      for (const more of await sheet.locator('summary, [aria-expanded=false]').all()) await more.click();
      await expect.poll(() => cutOff(page)).toEqual([]);
      const rows = sheet.locator('[data-page]:not([hidden]) button[aria-describedby], [data-page]:not([hidden]) li button');
      for (let index = 0; index < await rows.count(); index += 1) {
        const opens = await pages.count();
        await rows.nth(index).click();
        if (await pages.count() === opens) continue;
        await expect.poll(() => cutOff(page)).toEqual([]);
        await sheet.locator('[data-page]:not([hidden]) button').first().click();
      }

      await page.goto(`${flujo.baseURL}/chat?conversation=names&details=progress`);
      await letTwoSpeak(page, server);
      await expect.poll(() => cutOff(page)).toEqual([]);
      await context.close();
    }
  });
}
