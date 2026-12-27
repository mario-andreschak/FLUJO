/**
 * Ticket card (issue #379).
 *
 * Ticket text is untrusted, so the card renders it as safe rich text, shows
 * one pill per label, only offers navigation actions for the provenance it
 * actually has, and must not throw on a malformed record.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const push = jest.fn();
const mockCollectBugReportContext = jest.fn();
const mockOpenGitHubNewIssue = jest.fn();

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: (...args: unknown[]) => push(...args) }),
}));

jest.mock('@/frontend/components/ui/RichText', () => ({
  RichText: ({ text }: { text: string }) => {
    const React = jest.requireActual<typeof import('react')>('react');
    const pieces = text.split(/(\*\*[^*]+\*\*)/g).filter(Boolean).map((piece, at) =>
      piece.startsWith('**') && piece.endsWith('**')
        ? React.createElement('strong', { key: at }, piece.slice(2, -2))
        : piece);
    return React.createElement('div', { 'data-rich-text': '' }, pieces);
  },
}));

jest.mock('@/frontend/utils/bugReportContext', () => ({
  collectBugReportContext: () => mockCollectBugReportContext(),
  buildBugReportContext: () => ({
    appVersion: 'unknown',
    installMode: 'unknown',
    os: 'unknown',
    browser: 'unknown',
    pageUrl: 'unknown',
    timestamp: '2026-09-03T00:00:00.000Z',
  }),
}));

jest.mock('@/frontend/utils/openGitHubIssue', () => ({
  openGitHubNewIssue: (...args: unknown[]) => mockOpenGitHubNewIssue(...args),
}));

let mockTranslate: (key: string, values?: Record<string, string | number>) => string;
jest.mock('@/frontend/contexts/I18nContext', () => ({
  useI18n: () => ({ t: mockTranslate, formatDayAndTime: () => 'Jan 1, 2026, 9:00 AM' }),
}));

jest.mock('@/utils/logger', () => ({
  createLogger: () => ({ debug: jest.fn(), verbose: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }),
}));

import { TicketCard } from '@/frontend/components/Tickets/TicketCard';
import { SUPPORTED_LOCALES, type Translator } from '@/frontend/i18n';
import { translate } from '@/frontend/i18n/messages';
import type { Ticket } from '@/shared/types/ticket';

const onAsk = jest.fn();
const textOf = async (file: File) => new TextDecoder().decode(await file.arrayBuffer());

const ticket = (overrides: Partial<Ticket> = {}): Ticket => ({
  id: 'ticket-1',
  message: 'Please review the deploy',
  labels: ['ops', 'review'],
  status: 'open',
  createdAt: 1,
  updatedAt: 1,
  ...overrides,
});

beforeEach(() => {
  mockTranslate = (key, values) => key === 'tickets.attachment' ? `Ticket - ${values?.title}.md` : key;
  jest.clearAllMocks();
  mockCollectBugReportContext.mockResolvedValue({
    appVersion: '3.45.0',
    installMode: 'git',
    os: 'Windows',
    browser: 'Chrome',
    pageUrl: '/dashboard',
    timestamp: '2026-09-03T20:12:03.231Z',
  });
  localStorage.clear();
});

describe('TicketCard', () => {
  it('renders the message and one pill per label', () => {
    render(<TicketCard onAsk={onAsk} ticket={ticket({ title: 'Deploy' })} />);

    expect(screen.getByText('Deploy')).toBeInTheDocument();
    expect(screen.getByText('Please review the deploy')).toBeInTheDocument();
    expect(screen.getByText('ops')).toBeInTheDocument();
    expect(screen.getByText('review')).toBeInTheDocument();
  });

  it('shows the ticket text as safe rich text', () => {
    render(<TicketCard onAsk={onAsk} ticket={ticket({ message: '**Friday** <script>not code</script>' })} />);

    expect(screen.getByText('Friday').tagName).toBe('STRONG');
    expect(document.querySelector('script')).toBeNull();
  });

  it('says who wrote the ticket and when', () => {
    mockTranslate = (key, values) => key === 'tickets.from' ? `From ${values?.name} · ${values?.when}` : key;
    render(<TicketCard onAsk={onAsk} ticket={{ ...ticket({ source: 'agent' }), author: 'Inbox' } as Ticket} />);

    expect(screen.getByText('From Inbox · Jan 1, 2026, 9:00 AM')).toBeInTheDocument();
  });

  it('hides the conversation and flow actions when that provenance is missing', () => {
    render(<TicketCard onAsk={onAsk} ticket={ticket()} />);

    expect(screen.queryByText('tickets.action.openChat')).not.toBeInTheDocument();
    expect(screen.queryByText('tickets.action.openFlow')).not.toBeInTheDocument();
  });

  it('navigates to the linked conversation and flow when present', () => {
    render(<TicketCard onAsk={onAsk} ticket={ticket({ conversationId: 'conv-1', flowId: 'flow-1' })} />);

    fireEvent.click(screen.getByRole('button', { name: 'tickets.action.more' }));
    fireEvent.click(screen.getByText('tickets.action.openChat'));
    expect(push).toHaveBeenCalledWith(expect.stringContaining('conv-1'));

    fireEvent.click(screen.getByRole('button', { name: 'tickets.action.more' }));
    fireEvent.click(screen.getByText('tickets.action.openFlow'));
    expect(push).toHaveBeenCalledWith(expect.stringContaining('flow-1'));
  });

  it('opens a GitHub issue draft with ticket data and safe context', async () => {
    render(
      <TicketCard
        onAsk={onAsk}
        ticket={ticket({
          title: 'Deploy failed',
          conversationId: 'conv-1',
          messageId: 'message-1',
          flowId: 'flow-1',
          nodeId: 'node-1',
        })}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'tickets.action.more' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'tickets.action.reportBug' }));

    await waitFor(() => expect(mockOpenGitHubNewIssue).toHaveBeenCalledTimes(1));
    expect(mockCollectBugReportContext).toHaveBeenCalledTimes(1);
    const draft = mockOpenGitHubNewIssue.mock.calls[0][0] as {
      title: string;
      body: string;
      labels: string[];
    };
    expect(draft.title).toBe('Deploy failed');
    expect(draft.labels).toEqual(['bug']);
    expect(draft.body).toContain('    Please review the deploy');
    expect(draft.body).toContain('#### Conversation ID\n\n    conv-1');
    expect(draft.body).toContain('#### Message ID\n\n    message-1');
    expect(draft.body).toContain('#### Flow ID\n\n    flow-1');
    expect(draft.body).toContain('#### Node ID\n\n    node-1');
    expect(draft.body).toContain('App version: 3.45.0');
    expect(push).not.toHaveBeenCalled();
  });

  it('reports without optional provenance when context collection fails', async () => {
    mockCollectBugReportContext.mockRejectedValueOnce(new Error('context unavailable'));
    render(<TicketCard onAsk={onAsk} ticket={ticket()} />);

    fireEvent.click(screen.getByRole('button', { name: 'tickets.action.more' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'tickets.action.reportBug' }));

    await waitFor(() => expect(mockOpenGitHubNewIssue).toHaveBeenCalledTimes(1));
    const draft = mockOpenGitHubNewIssue.mock.calls[0][0] as {
      title: string;
      body: string;
    };
    expect(draft.title).toBe('Ticket report');
    expect(draft.body).toContain('    Please review the deploy');
    expect(draft.body).toContain('App version: unknown');
    expect(draft.body).not.toContain('#### Conversation ID');
    expect(draft.body).not.toContain('#### Flow ID');
    expect(push).not.toHaveBeenCalled();
  });

  it('attaches the ticket and leaves the message itself empty for Ask FLUJO', async () => {
    render(<TicketCard onAsk={onAsk} ticket={ticket({ title: 'Deploy' })} />);

    fireEvent.click(screen.getByText('tickets.action.askFlujo'));

    const [attachment, chatId] = onAsk.mock.lastCall ?? [];
    expect(attachment).toBeInstanceOf(File);
    expect((attachment as File).name).toContain('Deploy');
    expect(await textOf(attachment as File)).toContain('Please review the deploy');
    expect(chatId).toBeUndefined();
  });

  it('fires delete, status toggle and selection callbacks', () => {
    const onDelete = jest.fn();
    const onToggleStatus = jest.fn();
    const onToggleSelect = jest.fn();

    render(
      <TicketCard
        onAsk={onAsk}
        ticket={ticket()}
        selectable
        selected={false}
        onDelete={onDelete}
        onToggleStatus={onToggleStatus}
        onToggleSelect={onToggleSelect}
      />,
    );

    fireEvent.click(screen.getByLabelText('tickets.action.select'));
    expect(onToggleSelect).toHaveBeenCalledWith('ticket-1');

    fireEvent.click(screen.getByRole('button', { name: 'tickets.action.markDone' }));
    expect(onToggleStatus).toHaveBeenCalledWith(expect.objectContaining({ id: 'ticket-1' }));

    fireEvent.click(screen.getByRole('button', { name: 'tickets.action.more' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'tickets.action.delete' }));
    expect(onDelete).toHaveBeenCalledWith('ticket-1');
  });

  it('offers reopen instead of mark-done for a completed ticket', () => {
    render(<TicketCard onAsk={onAsk} ticket={ticket({ status: 'done' })} onToggleStatus={jest.fn()} />);

    expect(screen.getByRole('button', { name: 'tickets.action.reopen' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'tickets.action.markDone' })).not.toBeInTheDocument();
  });

  it('survives a malformed record whose labels are missing', async () => {
    const malformed = { id: 'ticket-2', message: 'no labels', status: 'open', createdAt: 0, updatedAt: 0 } as unknown as Ticket;

    expect(() => render(<TicketCard onAsk={onAsk} ticket={malformed} />)).not.toThrow();
    expect(screen.getByText('no labels')).toBeInTheDocument();

    fireEvent.click(screen.getByText('tickets.action.askFlujo'));
    expect(await textOf(onAsk.mock.lastCall?.[0] as File)).not.toContain('Labels:');
  });
});

describe('tickets FLUJO files itself (#2020)', () => {
  const problem = ticket({
    title: 'Problem in Inbox', message: 'A run nobody was watching reported …', source: 'host',
    labels: ['problem-report', 'credential', 'mine'],
    event: {
      kind: 'problem-report', agent: 'Inbox', leftOut: 4,
      reports: [
        { kind: 'credential', detail: 'The mail server refused {agent}.', canContinue: false, reportedAt: '', count: 2 },
        { kind: 'environment', detail: 'No disk space.', canContinue: true, reportedAt: '', count: 1 },
        { kind: 'other', detail: 'Went around in a circle.', systemDetail: { kind: 'step_circle', step: 'Writer' }, canContinue: false, reportedAt: '', count: 1 },
        { kind: 'other', detail: 'A step went around in a circle.', systemDetail: { kind: 'step_circle' }, canContinue: false, reportedAt: '', count: 1 },
        { kind: 'missing_input', detail: 'Asked while nobody could answer: Ordner?', systemDetail: { kind: 'unanswered_question', asked: 'Ordner? (A / B)' }, canContinue: true, reportedAt: '', count: 1 },
      ],
    },
  });
  const speak = (locale: (typeof SUPPORTED_LOCALES)[number]['code']) => {
    mockTranslate = ((key, values) => translate(locale, key, values)) as Translator as typeof mockTranslate;
  };

  it('says what happened in the chosen language and keeps what the agent wrote', async () => {
    speak('de');
    render(<TicketCard onAsk={onAsk} ticket={problem} />);
    expect(screen.getByText('Problem in Inbox')).toBeInTheDocument();
    expect(screen.getByText(/niemand zusah/)).toHaveTextContent([
      'Ein Lauf, bei dem niemand zusah, hat Probleme gemeldet, die er nicht selbst lösen konnte:',
      '- Anmeldung oder Schlüssel · konnte nicht weitergehen · 2-mal: The mail server refused {agent}.',
      '- Umgebung · ging weiter: No disk space.',
      `- Sonstiges · konnte nicht weitergehen: ${translate('de', 'automations.card.problem.stepCircle', { step: 'Writer' })}`,
      `- Sonstiges · konnte nicht weitergehen: ${translate('de', 'automations.card.problem.stepCircleUnnamed')}`,
      '- Fehlende Eingabe · ging weiter: Gefragt, als niemand antworten konnte: Ordner? (A / B)',
      '- Weitere Probleme, die hier fehlen: 4',
    ].join(' '));
    expect(screen.getByText('Gemeldetes Problem')).toBeInTheDocument();
    expect(screen.getByText('mine')).toBeInTheDocument();

    fireEvent.click(screen.getByText('FLUJO fragen'));
    const draft = await textOf(onAsk.mock.lastCall?.[0] as File);
    expect(draft).toContain('die er nicht selbst lösen konnte');
    expect(draft).toContain('\nGemeldetes Problem, Anmeldung oder Schlüssel, mine');
  });

  it.each(SUPPORTED_LOCALES.map(({ code }) => code))('leaves no gap and no English behind in %s', (locale) => {
    speak(locale);
    const damaged = (['saved-values-damaged', 'waiting-messages-damaged', 'owner-accounts-damaged'] as const).map(kind =>
      ticket({ id: kind, title: 'It could not be read', message: 'A file …', event: { kind, file: 'C:\\db\\index.json.bak' } }));
    render(<><TicketCard onAsk={onAsk} ticket={{ ...problem, id: 'a' }} />{damaged.map(one => <TicketCard onAsk={onAsk} key={one.id} ticket={one} />)}</>);
    const [first, ...others] = screen.getAllByRole('article');
    for (const other of others) expect(other).toHaveTextContent('C:\\db\\index.json.bak');
    const said = [first, ...others].map(({ textContent }) => textContent).join('');
    expect(said.replace('{agent}', '')).not.toMatch(/\{|\}|tickets\./);
    if (locale !== 'en') expect(said).not.toMatch(/nobody|went on|went around|could not|A step/);
  });

  it('reports a bug in the English saved with the ticket, which the readers of the report understand', async () => {
    speak('zh-CN');
    render(<TicketCard onAsk={onAsk} ticket={problem} />);
    fireEvent.click(screen.getByRole('button', { name: /更多操作/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: '报告错误' }));
    await waitFor(() => expect(mockOpenGitHubNewIssue).toHaveBeenCalledTimes(1));
    expect(mockOpenGitHubNewIssue.mock.calls[0][0]).toMatchObject({
      title: 'Problem in Inbox', body: expect.stringContaining('    A run nobody was watching reported …'),
    });
  });

  it.each([
    ['no event, as in tickets from before', undefined],
    ['an event of a newer FLUJO', { kind: 'something-new' }],
    ['a report of an unknown kind', { kind: 'problem-report', reports: [{ kind: 'new', detail: 'x', canContinue: true, count: 1 }] }],
    ['a damaged event', { kind: 'problem-report', reports: [null] }],
  ])('shows the saved text for %s', (_name, event) => {
    speak('de');
    render(<TicketCard onAsk={onAsk} ticket={{ ...problem, event: event as Ticket['event'] }} />);
    expect(screen.getByText('A run nobody was watching reported …')).toBeInTheDocument();
    expect(screen.getByText('problem-report')).toBeInTheDocument();
  });
});
