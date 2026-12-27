/** @jest-environment ./jest.environment.jsdom.cjs */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import AppSignIn from '@/frontend/components/mcp/page/AppSignIn';
import type { AppConfig } from '@/frontend/components/mcp/page/appFacts';

const notes = { name: 'notes', transport: 'streamable', serverUrl: 'https://notes.example/mcp', oauthTokens: {}, env: {} } as unknown as AppConfig;

it('offers to sign in again when a tool of a working app asks for one more right', async () => {
  const ask = jest.fn(async () => ({ ok: true, json: async () => ({ alreadyAuthorized: true }) }));
  global.fetch = ask as unknown as typeof fetch;
  jest.spyOn(window, 'open').mockReturnValue({ close: jest.fn() } as unknown as Window);
  const onRestart = jest.fn();
  const props = { app: notes, state: { kind: 'works' as const }, onLook: jest.fn(), onRestart, onNeedsClient: jest.fn() };
  const { rerender } = render(<AppSignIn {...props} />);
  expect(screen.queryByRole('button', { name: 'Sign in again' })).not.toBeInTheDocument();
  rerender(<AppSignIn {...props} asksForMoreRights />);
  expect(screen.getByText('It can do more once you sign in to notes.')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Sign in again' }));
  await waitFor(() => expect(onRestart).toHaveBeenCalled());
  expect(ask).toHaveBeenCalledWith('/api/oauth/initiate', expect.objectContaining({ method: 'POST' }));
});
