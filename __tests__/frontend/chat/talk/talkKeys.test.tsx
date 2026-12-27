/** @jest-environment ./jest.environment.jsdom.cjs */
import { act, fireEvent, screen } from '@testing-library/react';
import { goOnWriting, MESSAGE_FIELD } from '@/frontend/utils/messageField';
import { actionsOf, messageWith, openTalk, wait, withMatter } from './openTalk';
import { answers, asks } from './talkFixtures';

const TABBABLE = 'a[href], button, input, textarea, [tabindex="0"]';

/** What a browser does with the key when the page leaves it alone. */
function press(key: string, { shiftKey = false } = {}) {
  const goesOn = fireEvent.keyDown(document.activeElement!, { key, shiftKey });
  if (key !== 'Tab' || !goesOn) return;
  const from = document.activeElement!;
  const side = shiftKey ? Node.DOCUMENT_POSITION_PRECEDING : Node.DOCUMENT_POSITION_FOLLOWING;
  const all = [...document.querySelectorAll<HTMLElement>(TABBABLE)].filter(place => place.tabIndex >= 0 && from.compareDocumentPosition(place) & side);
  act(() => all.at(shiftKey ? -1 : 0)?.focus());
}
const focused = () => document.activeElement?.closest('[data-message]')?.getAttribute('data-message');

const talk = Array.from({ length: 60 }, (_, index) => index % 2 ? answers(`${index}`, `Answer ${index}`) : asks(`${index}`, `Question ${index}`));

/** The talk between something before it and the message box. */
async function openBetween(messages = talk) {
  document.body.innerHTML = '';
  const before = document.body.appendChild(document.createElement('button'));
  const page = await openTalk(messages);
  const field = document.body.appendChild(document.createElement('textarea'));
  field.id = MESSAGE_FIELD;
  act(() => before.focus());
  return { before, field, page };
}

it('is one stop, however long it is: in, to the buttons of the message, and out', async () => {
  const { before, field } = await openBetween();
  press('Tab');
  expect(focused()).toBe('59');
  press('Tab');
  expect(document.activeElement).toBe(screen.getAllByRole('button', { name: 'Copy' })[0]);
  press('Tab');
  expect(document.activeElement).toBe(field);
  press('Tab', { shiftKey: true });
  expect(document.activeElement).toBe(messageWith('59'));
  press('Tab', { shiftKey: true });
  expect(document.activeElement).toBe(before);
});

it('goes from message to message with the arrow keys, and through what is in one', async () => {
  await openBetween();
  press('Tab');
  press('ArrowUp');
  press('ArrowUp');
  expect(document.activeElement).toBe(messageWith('57'));
  press('ArrowDown');
  expect(document.activeElement).toBe(messageWith('58'));
  press('ArrowRight');
  press('ArrowRight');
  expect(focused()).toBe('58');
  expect(document.activeElement?.closest('[role="toolbar"]')).not.toBeNull();
  press('ArrowLeft');
  press('ArrowLeft');
  expect(document.activeElement).toBe(messageWith('58'));
});

it('goes through the editor before it leaves the talk, and leaves the editor with Escape from each part of it', async () => {
  const { field } = await openBetween([asks('mine', 'Original'), answers('answer', 'Answer')]);
  const edit = async () => {
    fireEvent.click((await actionsOf('mine')).getByRole('button', { name: 'Edit' }));
    await wait();
    expect(document.activeElement).toBe(screen.getByLabelText('Change your message'));
  };
  await edit();

  press('Tab');
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Send' }));
  press('Tab');
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' }));
  press('Tab');
  expect(document.activeElement).toBe(field);

  for (const part of [screen.getByRole('button', { name: 'Send' }), screen.getByLabelText('Change your message')]) {
    act(() => part.focus());
    press('Escape');
    await wait();
    expect(screen.queryByLabelText('Change your message')).toBeNull();
    if (part.tagName === 'BUTTON') await edit();
  }
});

it('leaves the arrow keys to the browser while there is more of a message to read', async () => {
  await openBetween();
  press('Tab');
  const long = messageWith('59');
  const isAt = (top: number) => { long.getBoundingClientRect = () => new DOMRect(0, top, 600, 474); };
  screen.getByTestId('talk-scroller').getBoundingClientRect = () => new DOMRect(0, 0, 640, 192);
  isAt(-100);
  expect(fireEvent.keyDown(long, { key: 'ArrowUp' })).toBe(true);
  expect(fireEvent.keyDown(long, { key: 'ArrowDown' })).toBe(true);
  expect(document.activeElement).toBe(long);
  isAt(0);
  press('ArrowUp');
  expect(document.activeElement).toBe(messageWith('58'));
});

it('leaves the arrow keys to an open menu', async () => {
  await openBetween();
  press('Tab');
  fireEvent.click(screen.getByRole('button', { name: 'More' }));
  await wait();
  const entry = document.activeElement!;
  expect(entry.getAttribute('role')).toBe('menuitem');
  press('ArrowDown');
  expect(document.activeElement?.getAttribute('role')).toBe('menuitem');
});

it('stops at a card that asks, and goes on to the message box once it is answered', async () => {
  document.body.innerHTML = '';
  const page = await withMatter({ kind: 'question', questions: [{ id: 'q', question: 'Which colour?', options: [{ label: 'Red' }, { label: 'Blue' }] }] } as never);
  const field = document.body.appendChild(document.createElement('textarea'));
  field.id = MESSAGE_FIELD;
  act(() => messageWith('2').focus());
  press('Tab');
  press('Tab');
  const card = document.querySelector<HTMLElement>('[data-card]')!;
  expect(document.activeElement).toBe(card);
  press('Tab');
  expect(card.contains(document.activeElement)).toBe(true);
  act(() => card.querySelector('button')!.focus());
  act(() => { page.server.answer('matter', { action: 'answer' } as never); });
  await wait();
  expect(document.querySelector('[data-card]')).toBeNull();
  expect(document.activeElement).toBe(field);
});

it('says so when there is no message box to go on in', () => {
  document.body.innerHTML = '';
  expect(goOnWriting()).toBe(false);
});
