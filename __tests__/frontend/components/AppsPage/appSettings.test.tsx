import { fireEvent, render, renderHook, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { ThemeProvider } from '@mui/material/styles';
import AppSettings from '@/frontend/components/mcp/page/AppSettings';
import { useAppValueDrafts } from '@/frontend/components/mcp/page/useAppValueDrafts';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import { createAppTheme } from '@/frontend/utils/muiTheme';
import { app } from './app';

jest.mock('@/frontend/contexts/StorageContext', () => ({ useStorage: () => ({ globalEnvVars: {} }) }));

const settings = (shown: ReturnType<typeof app>) => (
  <I18nProvider>
    <ThemeProvider theme={createAppTheme('light')}>
      <AppSettings app={shown} onRename={async () => undefined} onSave={async () => undefined} />
    </ThemeProvider>
  </I18nProvider>
);
const program = (name: string) => app(name, { env: { MAIL_KEY: 'saved' } });
const address = (name: string) => app(name, { transport: 'streamable', serverUrl: 'https://mail.example/mcp', headers: { 'X-Team': 'saved' } });
const typeKey = () => fireEvent.change(screen.getByLabelText('MAIL_KEY'), { target: { value: 'typed-secret' } });

it('lets the window close without a question once the app with unsaved values is gone', () => {
  const mayClose = () => window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
  const { result } = renderHook(useAppValueDrafts);
  result.current.set('mail:env', []);
  result.current.set('mail:headers', []);
  expect(mayClose()).toBe(false);
  result.current.forget('mail');
  expect(mayClose()).toBe(true);
});

it('never sends the unsaved values of a program along as headers when the app moves to an address', () => {
  const { rerender } = render(settings(program('mail')));
  typeKey();
  rerender(settings(address('mail')));
  expect(screen.queryByDisplayValue('typed-secret')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  expect(screen.getByLabelText('X-Team')).toHaveValue('saved');
  rerender(settings(program('mail')));
  expect(screen.getByLabelText('MAIL_KEY')).toHaveValue('typed-secret');
});

it('keeps unsaved values with an app that gets another name', () => {
  const { rerender, unmount } = render(settings(program('post')));
  typeKey();
  rerender(settings(program('letters')));
  unmount();
  render(settings(program('letters')));
  expect(screen.getByLabelText('MAIL_KEY')).toHaveValue('typed-secret');
});
