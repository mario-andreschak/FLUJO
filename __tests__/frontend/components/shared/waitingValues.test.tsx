import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { useWhyBroken } from '@/frontend/components/mcp/page/useWhyBroken';
import type { AppConfig } from '@/frontend/components/mcp/page/appFacts';
import WaitingValues from '@/frontend/components/shared/values/WaitingValues';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import { valueWaitsText, type WaitingValue } from '@/shared/types/valuePlaces';
import { installChangeStream } from '../../../helpers/changeStream';

const asked: WaitingValue = { value: 'CRM_KEY', kind: 'app', name: 'crm', address: 'https://other.example/mcp', askedBy: 'Cleo' };

describe('a shared value that waits for a yes', () => {
  let waiting: WaitingValue[];
  let sent: unknown[];
  let answer: Response | undefined;
  let changes: ReturnType<typeof installChangeStream>;

  beforeEach(() => {
    changes = installChangeStream();
    [waiting, sent, answer] = [[asked], [], undefined];
    globalThis.fetch = jest.fn(async (_url, init?: RequestInit) => {
      if (init?.method !== 'PUT') return { ok: true, json: async () => ({ waiting }) } as Response;
      sent.push(JSON.parse(init.body as string));
      if (!answer) waiting = [];
      return answer ?? { ok: true, json: async () => ({}) } as Response;
    }) as typeof fetch;
  });

  const show = (showsRefused = false, of?: WaitingValue['kind'][]) => render(<I18nProvider><WaitingValues of={of} showsRefused={showsRefused} /></I18nProvider>);

  it.each([['Yes, it may go there', true], ['No', false]])('names value, app, address and person, and "%s" answers once', async (button, mayGo) => {
    show();
    const question = (await screen.findByText(/Cleo wants to use the shared value “CRM_KEY” in “crm”\. It would go to https:\/\/other\.example\/mcp\./)).closest<HTMLElement>('[role="alert"]')!;
    fireEvent.click(within(question).getByRole('button', { name: button }));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(sent).toEqual([{ value: 'CRM_KEY', kind: 'app', address: 'https://other.example/mcp', mayGo }]);
  });

  it('keeps the question when the answer could not be saved', async () => {
    answer = { ok: false, status: 503, json: async () => ({ error: 'locked' }) } as Response;
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Yes, it may go there' }));
    expect(await screen.findByText('Your answer was not saved. Try again.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Yes, it may go there' })).toBeInTheDocument();
  });

  it('comes up while the page is open', async () => {
    waiting = [];
    show();
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(screen.queryByRole('alert')).toBeNull();
    waiting = [asked];
    act(() => { changes.open()[0].hello(); changes.changed('values'); });
    expect(await screen.findByText(/Cleo wants to use/, undefined, { timeout: 5_000 })).toBeInTheDocument();
  });

  it('shows a no only where it can be changed', async () => {
    waiting = [{ ...asked, isRefused: true }];
    const { unmount } = show();
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(screen.queryByRole('alert')).toBeNull();
    unmount();
    show(true);
    fireEvent.click(await screen.findByRole('button', { name: 'Let it go there after all' }));
    await waitFor(() => expect(sent).toMatchObject([{ mayGo: true }]));
  });

  it('is asked on the page of the app or the AI it is about', async () => {
    waiting = [asked, { ...asked, kind: 'ai', name: 'Writer' }];
    show(false, ['ai']);
    expect(await screen.findByText(/in “Writer”/)).toBeInTheDocument();
    expect(screen.queryByText(/in “crm”/)).toBeNull();
  });

  it('is the reason on the page of an app that could not start', () => {
    const Why = () => <p>{useWhyBroken()({ name: 'crm' } as AppConfig, { kind: 'broken', reason: valueWaitsText('CRM_KEY', asked) }).text}</p>;
    render(<I18nProvider><Why /></I18nProvider>);
    expect(screen.getByText('The shared value “CRM_KEY” was not sent to “crm” (https://other.example/mcp). It waits for a yes from somebody who may see keys.')).toBeInTheDocument();
  });
});
