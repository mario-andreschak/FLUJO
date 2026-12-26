/** "Copied" only when it is true, also at an address without https and out of an open menu. */
import { useState } from 'react';
import { Menu, MenuItem } from '@mui/material';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import CopyByHand from '@/frontend/components/shared/CopyByHand';
import { copyText, notCopied } from '@/frontend/utils/copyText';

let clipboard = 'OLD TEXT';
/** Copies what is marked, and says that it worked whatever happened, as browsers do. */
let browserCopies: (command: string) => boolean;

function browserWithoutClipboard() {
  browserCopies = () => {
    const event = Object.assign(new Event('copy', { bubbles: true, cancelable: true }), {
      clipboardData: { setData: (_type: string, text: string) => { clipboard = text; } },
    });
    const marked = document.activeElement;
    if (marked instanceof HTMLTextAreaElement) marked.dispatchEvent(event);
    return true;
  };
}

function MenuWithCopy({ text }: { text: string }) {
  const [said, setSaid] = useState<boolean>();
  return (
    <Menu open anchorEl={document.body}>
      <MenuItem onClick={() => void copyText(text).then(setSaid)}>{said === undefined ? 'Copy link' : said ? 'Link copied' : 'Not copied'}</MenuItem>
    </Menu>
  );
}

beforeEach(() => {
  clipboard = 'OLD TEXT';
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
  Object.defineProperty(document, 'execCommand', { configurable: true, value: (command: string) => browserCopies(command) });
  browserWithoutClipboard();
  notCopied.forget();
});

it('copies out of an open menu at an address without https, and leaves the focus in the menu', async () => {
  render(<MenuWithCopy text="http://192.168.1.5:4200/chat" />);
  fireEvent.click(screen.getByRole('menuitem', { name: 'Copy link' }));
  const entry = await screen.findByRole('menuitem', { name: 'Link copied' });
  expect(clipboard).toBe('http://192.168.1.5:4200/chat');
  expect(entry.closest('[role="menu"]')).toContainElement(document.activeElement as HTMLElement);
  expect(document.querySelector('textarea')).toBeNull();
});

it('uses the clipboard of the browser where there is one', async () => {
  const writeText = jest.fn(async (text: string) => { clipboard = text; });
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  expect(await copyText('a text')).toBe(true);
  expect(clipboard).toBe('a text');
});

it.each([
  ['says that it copied and did not', () => true],
  ['says that it did not', () => false],
  ['knows no way to copy at all', () => { throw new Error('unknown'); }],
])('shows the text, marked, when the browser %s', async (_what, browser) => {
  browserCopies = browser;
  render(<CopyByHand />);
  await act(async () => { expect(await copyText('the whole text')).toBe(false); });
  expect(clipboard).toBe('OLD TEXT');
  const field = await screen.findByLabelText<HTMLTextAreaElement>(/The text is marked/);
  expect(field).toHaveValue('the whole text');
  expect(field).toHaveFocus();
  expect([field.selectionStart, field.selectionEnd]).toEqual([0, 'the whole text'.length]);

  browserWithoutClipboard();
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(clipboard).toBe('the whole text');
});
