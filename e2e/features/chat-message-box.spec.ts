import { test, expect, type Page } from '@playwright/test';
import type { ChatSetup } from '@/shared/types/chatPage';
import { standInSetup } from '../../__tests__/frontend/chat/standInServer';
import { startChatStandIn } from '../support/chatStandIn';
import { flujoFor } from '../support/flujo';
import { workWithoutBreak } from './workWithoutBreak';

const flujo = flujoFor(test);
let chats: Awaited<ReturnType<typeof startChatStandIn>>;

test.beforeEach(async ({ page }) => {
  chats = await startChatStandIn();
  await chats.use(page);
});
test.afterEach(() => chats.close());

const folder = { path: 'C:\\work\\shop', name: 'shop' };
const long = 'annual report for the northern region with every single appendix';
const field = (page: Page) => page.locator('textarea').first();
const box = (page: Page) => field(page).locator('xpath=ancestor::div[2]');
const said = (chat = 'a') => chats.server.talk(chat).messages.map(message => message.content);

async function openChat(page: Page, { working = false, language = 'en', ...setup }: Partial<ChatSetup> & { working?: boolean; language?: string } = {}) {
  chats.server.addChat({ id: 'a', title: 'A chat', setup: { ...standInSetup, folder, ...setup } });
  if (working) chats.server.startRun('a');
  await open(page, '?conversation=a', language);
  await expect(page.getByRole('button', { name: /Claude|annual/ }).first()).toBeAttached();
}

async function open(page: Page, query = '', language = 'en') {
  await page.addInitScript(locale => localStorage.setItem('flujo.locale', locale), language);
  await page.goto(`${flujo.baseURL}/${query && `chat${query}`}`);
  await expect(field(page)).toBeVisible();
}

/** Everything one needs to write and to send is in this part of the window, however much stands around it. */
async function expectRoom(page: Page, { bottom, send = 'Send' }: { bottom?: number; send?: string } = {}) {
  const end = bottom ?? page.viewportSize()!.height;
  await expect.poll(async () => {
    const places = await Promise.all([box(page), field(page), page.getByRole('button', { name: send, exact: true })].map(one => one.boundingBox()));
    return places.flatMap((place, index) => place && place.y >= 0 && place.y + place.height <= end + 1 && place.height > 23
      ? [] : [`${['box', 'text', 'button'][index]}: ${JSON.stringify(place)}`]);
  }).toEqual([]);
}

/** The open list stands in the window, high enough for two names and the scrolling to the others. */
async function expectRoomForList(page: Page) {
  await expect.poll(async () => {
    const { y, height } = (await page.getByRole('listbox').locator('xpath=..').boundingBox())!;
    return Math.round(y) >= 0 && height >= 96;
  }).toBe(true);
}

/** Hands data to the page as the browser does after Ctrl+V or a drop. */
const give = (page: Page, kind: 'paste' | 'drop', given: { text?: string; files?: Array<{ name: string; size: number; type?: string }> }) =>
  field(page).evaluate((target, { kind: event, text, files = [] }) => {
    const data = new DataTransfer();
    if (text) data.setData('text/plain', text);
    for (const { name, size, type } of files) data.items.add(new File([new Uint8Array(size)], name, { type }));
    if (event === 'paste') target.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    else for (const type of ['dragover', 'drop']) document.body.dispatchEvent(new DragEvent(type, { dataTransfer: data, bubbles: true, cancelable: true }));
  }, { kind, ...given });

test('200 KB of pasted text become a file, and back in the box they do not make it slow or higher', async ({ page }) => {
  await openChat(page);
  const text = 'A line of the log, forty letters in all.\n'.repeat(5_000);
  await give(page, 'paste', { text });
  await expect(page.getByText('Pasted text.txt')).toBeVisible();
  await expect(field(page)).toHaveValue('');
  await expect.poll(() => chats.server.uploadedFiles().length).toBe(1);

  await page.getByRole('button', { name: 'Put in the box as text' }).click();
  await expect.poll(async () => (await field(page).inputValue()).length).toBeGreaterThan(200_000);
  await expect(page.getByText('Pasted text.txt')).toHaveCount(0);
  const { height } = (await field(page).boundingBox())!;
  expect(height).toBeLessThanOrEqual(Math.ceil(page.viewportSize()!.height * 0.4));
  const pictures = await field(page).evaluate(async target => {
    const times: number[] = [];
    for (let count = 0; count < 5; count += 1) {
      const from = performance.now();
      document.execCommand('insertText', false, 'x');
      await new Promise(resolve => { requestAnimationFrame(() => requestAnimationFrame(resolve)); });
      times.push(performance.now() - from);
    }
    return { times, end: (target as HTMLTextAreaElement).value.slice(-5) };
  });
  expect(pictures.end).toContain('x');
  expect(pictures.times.toSorted((left, right) => left - right)[2]).toBeLessThan(250);
  await page.keyboard.press('Control+Enter');
  await expect.poll(() => said().map(words => String(words).length > 200_000)).toEqual([true]);
});

test('30 files at once arrive, can be taken back, and leave the box in the window', async ({ page }) => {
  await openChat(page);
  await give(page, 'drop', { files: Array.from({ length: 30 }, (_, index) => ({ name: `picture-${index + 1}.bin`, size: 40_000 })) });
  await expect(page.getByRole('list', { name: 'Files' }).getByRole('listitem')).toHaveCount(30);
  await expect.poll(() => chats.server.uploadedFiles().length).toBe(30);
  await expect(field(page)).toBeInViewport();
  expect((await box(page).boundingBox())!.y).toBeGreaterThan(0);
  await page.getByRole('button', { name: 'Remove picture-7.bin' }).click();
  await expect(page.getByRole('list', { name: 'Files' }).getByRole('listitem')).toHaveCount(29);
  await page.getByRole('button', { name: 'Send' }).click();
  await expect.poll(() => chats.server.talk('a').messages[0]?.media?.length).toBe(29);
  await expect(page.getByRole('list', { name: 'Files' })).toHaveCount(0);
});

test('a large file goes on where it was after a reload', async ({ page }) => {
  await openChat(page);
  const size = 40 * 1024 * 1024;
  const offsets: number[] = [];
  let cut = true;
  await page.route(({ pathname }) => pathname.startsWith('/api/uploads/'), async route => {
    const offset = Number(new URL(route.request().url()).searchParams.get('offset'));
    if (cut && offset > 0) return route.abort();
    offsets.push(offset);
    return route.fallback();
  });
  await page.locator('input[type=file]').first().setInputFiles({ name: 'film.mov', mimeType: 'video/quicktime', buffer: Buffer.alloc(size) });
  await expect.poll(() => [...chats.arrived.values()]).toEqual([16 * 1024 * 1024]);
  await expect(page.getByText('Not uploaded yet. FLUJO keeps trying.', { exact: true })).toBeVisible();
  await page.reload();
  cut = false;
  await expect.poll(() => chats.server.uploadedFiles()).toEqual(['film.mov']);
  expect([...chats.arrived.values()]).toEqual([size]);
  expect(Math.max(...offsets)).toBe(32 * 1024 * 1024);
});

test('Enter twice sends once, and Enter belongs to the word being composed and to an open list', async ({ page }) => {
  await openChat(page);
  await field(page).fill('Only once');
  await field(page).evaluate(target => {
    for (let count = 0; count < 2; count += 1) target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  });
  await expect.poll(() => said()).toEqual(['Only once']);

  const keyboard = await page.context().newCDPSession(page);
  await field(page).focus();
  await keyboard.send('Input.imeSetComposition', { text: 'にほん', selectionStart: 3, selectionEnd: 3 });
  await keyboard.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 229 });
  await expect(field(page)).toHaveValue('にほん');
  expect(said()).toHaveLength(1);
  await keyboard.send('Input.insertText', { text: '日本' });
  await expect(field(page)).toHaveValue('日本');

  await page.keyboard.type(' @sales');
  await expect(page.getByRole('option', { name: /Sales agent/ })).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(field(page)).toHaveValue('日本 @Sales agent ');
  expect(said()).toHaveLength(1);
  await page.keyboard.press('Enter');
  await expect.poll(() => said()[1]).toContain('[@Sales agent](/flows');
});

test('what one writes stays while the style file of a later part is still on its way', async ({ page }) => {
  const first = await (await page.request.get(`${flujo.baseURL}/chat`)).text();
  const held: Array<() => void> = [];
  await page.route('**/_next/static/css/**', async route => {
    if (!first.includes(new URL(route.request().url()).pathname)) await new Promise<void>(go => { held.push(go); });
    await route.continue();
  });
  await openChat(page);
  await expect.poll(() => held.length).toBeGreaterThan(0);
  await field(page).pressSequentially('Every letter stays');
  await expect(field(page)).toHaveValue('Every letter stays');
  held.forEach(go => go());
});

test('names and commands are found without a pause among 300 agents, 200 apps with 4,000 tools and 300 commands', async ({ page }) => {
  const many = <Item,>(count: number, make: (index: number) => Item) => Array.from({ length: count }, (_, index) => make(index));
  await page.route('**/api/flow?*', route => route.fulfill({
    json: many(300, index => ({ id: `flow-${index}`, name: `Agent ${index} for offers`, description: 'Writes to customers', nodes: [], edges: [] })),
  }));
  await page.route('**/api/mcp/servers?*', route => route.fulfill({ json: many(200, index => ({ name: `app-${index}` })) }));
  await page.route('**/api/reference-search/apps*', route => route.fulfill({
    body: many(200, index => `${JSON.stringify({
      app: `app-${index}`,
      parts: many(20, tool => ({ kind: 'tool', id: `tool_${tool}`, name: `write_offer_${tool}`, about: 'Writes a new offer' })),
    })}\n`).join(''),
  }));
  await page.route('**/api/workflow-commands?*', route => route.fulfill({
    json: { commands: many(300, index => ({ name: `offer-${index}`, description: 'Checks an offer' })) },
  }));
  await openChat(page);
  await field(page).focus();
  for (const words of ['@offer', '/offer']) {
    const work = await workWithoutBreak(page, `async () => {
      for (const letter of ${JSON.stringify(words)}) {
        document.execCommand('insertText', false, letter);
        await new Promise(resolve => { setTimeout(resolve, 100); });
      }
    }`);
    await expect(page.getByRole('option').first()).toBeVisible();
    test.info().annotations.push({ type: words, description: `longest pause while typing: ${work[0]} ms` });
    expect(work[0]).toBeLessThan(50);
    await field(page).fill('');
  }
});

test('without a connection the message goes out later, once', async ({ page, context }) => {
  await openChat(page);
  await context.setOffline(true);
  await field(page).fill('Later');
  await page.keyboard.press('Enter');
  await expect(field(page)).toHaveValue('');
  await expect(field(page)).toBeFocused();
  await expect(page.locator('[data-message]').getByText('Later')).toBeVisible();
  await field(page).fill('Still writing');
  expect(said()).toEqual([]);
  chats.network.loseNextAnswer('sendMessage');
  await context.setOffline(false);
  await expect.poll(() => said(), { timeout: 60_000 }).toEqual(['Later']);
  await expect(field(page)).toHaveValue('Still writing');
  await page.reload();
  await expect(field(page)).toHaveValue('Still writing');
  await expect(page.locator('[data-message]')).toHaveCount(1);
  expect(said()).toEqual(['Later']);
});

test('what is written in one window stands in the other, with its files, and is sent once', async ({ page, context }) => {
  await openChat(page);
  const other = await context.newPage();
  await open(other, '?conversation=a');
  await field(page).fill('Begun here');
  await give(page, 'drop', { files: [{ name: 'notes.pdf', size: 200 }] });
  await expect(field(other)).toHaveValue('Begun here');
  await expect(other.getByRole('list', { name: 'Files' })).toContainText('notes.pdf');
  await field(other).fill('Finished there');
  await expect(field(page)).toHaveValue('Finished there');
  await field(other).press('Enter');
  await expect.poll(() => said()).toEqual(['Finished there']);
  await expect(field(page)).toHaveValue('');
  await expect(page.getByRole('list', { name: 'Files' })).toHaveCount(0);
});

test('the keyboard of a phone does not cover the box', async ({ page }) => {
  await page.addInitScript(() => {
    const viewport = Object.assign(new EventTarget(), { height: innerHeight, scale: 1 });
    Object.defineProperty(window, 'visualViewport', { value: viewport });
    Object.assign(window, { showKeyboard: (height: number) => {
      viewport.height = innerHeight - height;
      viewport.dispatchEvent(new Event('resize'));
    } });
  });
  await openChat(page);
  await field(page).fill('One\nTwo\nThree\nFour\nFive\nSix\nSeven\nEight\nNine\nTen\nEleven');
  await give(page, 'drop', { files: Array.from({ length: 6 }, (_, index) => ({ name: `picture-${index + 1}.bin`, size: 400 })) });
  await expect(page.getByRole('list', { name: 'Files' }).getByRole('listitem')).toHaveCount(6);
  await page.evaluate(() => (window as unknown as { showKeyboard: (height: number) => void }).showKeyboard(300));
  const { height } = page.viewportSize()!;
  await expectRoom(page, { bottom: height - 300 });
  await field(page).press('Control+End');
  await page.keyboard.type(' @s');
  await expect(page.getByRole('option').first()).toBeVisible();
  await expectRoomForList(page);
  await expectRoom(page, { bottom: height - 300 });
  await page.keyboard.press('Escape');
  await page.evaluate(() => (window as unknown as { showKeyboard: (height: number) => void }).showKeyboard(0));
  await expect.poll(async () => {
    const { y, height: own } = (await box(page).boundingBox())!;
    return y + own > height - 60;
  }).toBe(true);
});

test('after everything one does at the box the cursor is in the text again', async ({ page }) => {
  await openChat(page, { working: true });
  const button = (name: string | RegExp) => page.getByRole('button', { name });
  await field(page).fill('With the mouse');
  await button('Send').click();
  await expect(field(page)).toBeFocused();
  await field(page).fill('With the keyboard');
  await button('Send').focus();
  await page.keyboard.press('Enter');
  await expect(field(page)).toBeFocused();
  await expect.poll(() => said()).toEqual(['With the mouse', 'With the keyboard']);

  await button(/^Who answers/).click();
  await expect(button(/^Release check/)).toBeInViewport();
  await button(/^GPT 6\.1/).click();
  await expect(field(page)).toBeFocused();
  await expect(button('Who answers: GPT 6.1')).toBeAttached();
  await button('Add').click();
  await page.keyboard.press('Escape');
  await expect(field(page)).toBeFocused();

  await field(page).fill('After this');
  await button('When it is sent: Now').click();
  await page.getByRole('menuitemradio', { name: /After this is finished/ }).click();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('list', { name: 'Waiting messages' })).toContainText('After this');
  await button('Take back the message “After this”').click();
  await expect(page.getByRole('list', { name: 'Waiting messages' })).toHaveCount(0);
  await expect(field(page)).toBeFocused();
  await page.locator('[data-tour="chat-input"]').getByRole('button', { name: 'Stop' }).click();
  await expect(button('Send')).toBeVisible();
  await expect(field(page)).toBeFocused();
});

test('the first message makes the chat, and it is still there after a reload', async ({ page }) => {
  await open(page);
  await expect(page.getByRole('button', { name: 'Who answers: Claude Opus' })).toBeVisible();
  await field(page).fill('Hello');
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-message]').getByText('Hello')).toBeVisible();
  await expect(field(page)).toBeFocused();
  await expect(page).toHaveURL(/conversation=/);
  await page.reload();
  await expect(page.locator('[data-message]').getByText('Hello')).toBeVisible();
});

test('nothing is cut, wraps or jumps with long names and German words, at 200 % too', async ({ page }) => {
  const { width } = page.viewportSize()!;
  await page.setViewportSize({ width: Math.max(360, width / 2), height: 360 });
  await openChat(page, {
    working: true, language: 'de', level: 'matters',
    answerer: { kind: 'agent', id: 'flow-9', name: `The ${long}` }, folder: { path: `C:\\${long}`, name: long },
  });
  const tools = page.getByRole('button', { name: 'Hinzufügen', exact: true }).locator('xpath=..');
  const hint = await field(page).evaluate((target: HTMLTextAreaElement) => {
    const style = getComputedStyle(target);
    const pen = document.createElement('canvas').getContext('2d')!;
    pen.font = style.font;
    return pen.measureText(target.placeholder).width + parseFloat(style.paddingLeft) + parseFloat(style.paddingRight) - target.clientWidth;
  });
  expect(hint).toBeLessThanOrEqual(0);
  const before = await tools.boundingBox();
  await field(page).fill('x');
  const problems = await tools.evaluate(row => [
    ...(document.documentElement.scrollWidth > innerWidth ? ['the page scrolls sideways'] : []),
    ...[...row.querySelectorAll('button')].filter(button => button.offsetParent).flatMap(button => {
      const { left, right, top, bottom } = button.getBoundingClientRect();
      const line = row.getBoundingClientRect();
      const name = button.getAttribute('aria-label') ?? button.textContent!;
      return [
        ...(left < line.left - 1 || right > line.right + 1 ? [`${name} leaves the line`] : []),
        ...(top < line.top - 1 || bottom > line.bottom + 1 ? [`${name} is on another line`] : []),
        ...(right - left < 24 || bottom - top < 24 ? [`${name} is too small`] : []),
      ];
    }),
  ]);
  expect(problems).toEqual([]);
  expect(await tools.boundingBox()).toEqual(before);
  await field(page).fill('Zeile\n'.repeat(12));
  await give(page, 'drop', { files: Array.from({ length: 8 }, (_, index) => ({ name: `bild-${index + 1}.bin`, size: 400 })) });
  await expect(page.getByRole('list', { name: 'Dateien' }).getByRole('listitem')).toHaveCount(8);
  await expectRoom(page, { send: 'Senden' });
  await field(page).press('Control+End');
  await page.keyboard.type('@s');
  await expectRoomForList(page);
  await expectRoom(page, { send: 'Senden' });
});

test('a new chat has room for its text and its button too, whatever stands above them', async ({ page }) => {
  await page.setViewportSize({ width: page.viewportSize()!.width, height: 360 });
  await open(page);
  await field(page).fill('Line\n'.repeat(12));
  await give(page, 'drop', { files: Array.from({ length: 8 }, (_, index) => ({ name: `picture-${index + 1}.bin`, size: 400 })) });
  await expect(page.getByRole('list', { name: 'Files' }).getByRole('listitem')).toHaveCount(8);
  await page.getByRole('button', { name: 'Send', exact: true }).scrollIntoViewIfNeeded();
  await expect(field(page)).toBeInViewport();
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeInViewport();
  await field(page).fill('');
  await page.keyboard.type('@s');
  await expect(page.getByRole('option').first()).toBeInViewport();
  await expectRoomForList(page);
});

test('on Start the names have room too while a question waits for the person', async ({ page }) => {
  chats.server.addChat({ id: 'a', title: 'A chat', setup: { ...standInSetup, folder } });
  chats.server.ask('a', 'question');
  await open(page);
  await expect(page.getByRole('region', { name: 'Which one?' })).toBeVisible();
  await field(page).focus();
  await page.keyboard.type('@');
  await expect(page.getByRole('option').first()).toBeInViewport();
  await expectRoomForList(page);
  await page.getByRole('option').first().click();
  await expect(page.getByRole('listbox')).toHaveCount(0);
  await expect(field(page)).not.toHaveValue('@');
});

test('a message stays at its place from Enter until the agent has it', async ({ page }) => {
  await openChat(page);
  chats.server.isFull = true;
  await field(page).fill('Hello');
  await page.keyboard.press('Enter');
  const message = page.locator('[data-message]').getByText('Hello');
  await expect(message).toBeVisible();
  await expect.poll(() => chats.server.talk('a').outbox.length).toBe(1);
  await expect(page.getByRole('list', { name: 'Waiting messages' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Take back' })).toBeVisible();
  const before = await message.boundingBox();
  chats.server.isFull = false;
  chats.server.takeMessages('a');
  await expect.poll(() => said()).toEqual(['Hello']);
  await expect(page.getByRole('button', { name: 'Take back' })).toHaveCount(0);
  expect((await message.boundingBox())!.x).toBe(before!.x);
});

test('the upper edge makes the box higher without covering the last words, also with the keys and after a reload', async ({ page }) => {
  const words = Array.from({ length: 60 }, (_, at) => `Line ${at} of the answer.`).join('\n\n');
  chats.server.addChat({ id: 'a', title: 'A chat', messages: [
    { id: 'q', timestamp: 1, role: 'user', content: 'Tell me' }, { id: 'w', timestamp: 2, role: 'assistant', content: words },
  ] });
  await open(page, '?conversation=a');
  const last = page.getByText('Line 59 of the answer.');
  await expect(last).toBeInViewport();
  const edge = page.getByRole('separator', { name: 'Height of the message box' });
  const heightOf = async () => (await field(page).boundingBox())!.height;
  const usual = await heightOf();
  const lastIsSeen = async () => {
    const [text, around] = [(await last.boundingBox())!, (await edge.boundingBox())!];
    return text.y > 0 && text.y + text.height <= around.y + around.height;
  };

  const { x, y } = (await edge.boundingBox())!;
  await page.mouse.move(x + 50, y + 5);
  await page.mouse.down();
  await page.mouse.move(x + 50, y - 145, { steps: 5 });
  await expect.poll(heightOf).toBeGreaterThan(usual + 130);
  await expect.poll(lastIsSeen).toBe(true);
  await page.mouse.up();
  const dragged = await heightOf();
  expect(dragged).toBeGreaterThan(usual + 130);

  await page.reload();
  await expect.poll(heightOf).toBe(dragged);
  await expect.poll(lastIsSeen).toBe(true);
  await edge.focus();
  await page.keyboard.press('ArrowDown');
  await expect.poll(heightOf).toBe(dragged - 26);
  await edge.dblclick();
  await expect.poll(heightOf).toBe(usual);
});
