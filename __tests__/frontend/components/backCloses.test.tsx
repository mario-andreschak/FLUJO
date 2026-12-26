/** Back, and the gesture for it, closes what lies over the page, the topmost first, and only then leaves the page. */
import { useState, type ReactNode } from 'react';
import { MenuItem, Menu, Select, ThemeProvider } from '@mui/material';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import { Question, Sheet } from '@/frontend/components/ui';
import { usePageAddress } from '@/frontend/hooks/usePageAddress';
import { writeAddress } from '@/frontend/hooks/useSearchOf';
import { createAppTheme } from '@/frontend/utils/muiTheme';

jest.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(window.location.search) }));

const theme = createAppTheme('light');
const show = (page: ReactNode) => render(<I18nProvider><ThemeProvider theme={theme}>{page}</ThemeProvider></I18nProvider>);
const pause = (ms: number) => act(() => new Promise<void>(resolve => { setTimeout(resolve, ms); }));
const back = async () => {
  await act(async () => { window.history.back(); });
  await pause(60);
};
const address = () => window.location.pathname + window.location.search;
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

function Chat({ asksFirst = false }: { asksFirst?: boolean }) {
  const [isMenu, setIsMenu] = useState(false);
  const [isSetup, setIsSetup] = useState(false);
  const [isAsked, setIsAsked] = useState(false);
  return (
    <>
      <button onClick={() => setIsMenu(true)}>More</button>
      <Menu open={isMenu} anchorEl={document.body} onClose={() => setIsMenu(false)}>
        <MenuItem onClick={() => { setIsMenu(false); setIsSetup(true); }}>Setup</MenuItem>
        <MenuItem onClick={() => { setIsMenu(false); writeAddress('pushState', '/agents'); }}>Agents</MenuItem>
      </Menu>
      <Sheet open={isSetup} title="Setup" onClose={() => (asksFirst ? setIsAsked(true) : setIsSetup(false))}>
        <button onClick={() => setIsAsked(true)}>Forget it</button>
      </Sheet>
      <Question open={isAsked} title="Forget it?" actionLabel="Forget" safeLabel="Keep"
        onAction={() => { setIsAsked(false); setIsSetup(false); }} onClose={() => setIsAsked(false)} />
      <Select value="one"><MenuItem value="one">One</MenuItem><MenuItem value="two">Two</MenuItem></Select>
    </>
  );
}

const isGone = (role: string, name?: string) => waitFor(() => expect(screen.queryByRole(role, { name })).not.toBeInTheDocument());

beforeEach(() => {
  window.history.pushState(null, '', '/before');
  window.history.pushState(null, '', '/chat');
});

it('closes one after the other, and then leaves the page', async () => {
  show(<Chat />);
  press('More');
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Setup' }));
  fireEvent.click(within(await screen.findByRole('dialog', { name: 'Setup' })).getByRole('button', { name: 'Forget it' }));
  await screen.findByRole('dialog', { name: 'Forget it?' });
  await back();
  await isGone('dialog', 'Forget it?');
  expect(screen.getByRole('dialog', { name: 'Setup' })).toBeInTheDocument();
  await back();
  await isGone('dialog');
  expect(address()).toBe('/chat');
  await back();
  expect(address()).toBe('/before');
});

it('closes the choices of a field', async () => {
  show(<Chat />);
  fireEvent.mouseDown(screen.getByRole('combobox'));
  await screen.findByRole('listbox');
  await back();
  await isGone('listbox');
  expect(address()).toBe('/chat');
});

it('leaves at the first press when everything was closed in another way', async () => {
  show(<Chat />);
  press('More');
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Setup' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Forget it' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Forget' }));
  await isGone('dialog');
  await back();
  expect(address()).toBe('/before');
});

it('comes back from a page chosen in the menu to the page with the menu', async () => {
  show(<Chat />);
  press('More');
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Agents' }));
  expect(address()).toBe('/agents');
  await isGone('menu');
  await back();
  expect(address()).toBe('/chat');
  await back();
  expect(address()).toBe('/before');
});

it('keeps what asks first, and Back answers the question', async () => {
  show(<Chat asksFirst />);
  press('More');
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Setup' }));
  await screen.findByRole('dialog', { name: 'Setup' });
  await back();
  await screen.findByRole('dialog', { name: 'Forget it?' });
  await pause(500);
  await back();
  await isGone('dialog', 'Forget it?');
  expect(screen.getByRole('dialog', { name: 'Setup' })).toBeInTheDocument();
  expect(address()).toBe('/chat');
});

function List() {
  const { params, open, close } = usePageAddress('/chat');
  return (
    <>
      <button onClick={() => open({ add: '1' })}>Add</button>
      <Sheet open={params.has('add')} title="Add an app" onClose={() => close({ add: null })}>Ways</Sheet>
    </>
  );
}

it.each([
  ['Back', back],
  ['its own button', async () => { press('Close'); await pause(60); }],
])('goes one step when what is open stands in the address too, with %s', async (_how, closeIt) => {
  show(<List />);
  press('Add');
  await screen.findByRole('dialog');
  expect(address()).toBe('/chat?add=1');
  await closeIt();
  await isGone('dialog');
  expect(address()).toBe('/chat');
  await back();
  expect(address()).toBe('/before');
});
