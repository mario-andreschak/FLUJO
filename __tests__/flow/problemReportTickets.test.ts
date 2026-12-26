/**
 * #1701 plan PR 8b: problems a run nobody watched reported outlive the run.
 * A saved top-level run files one ticket per conversation and rewrites it
 * when it reports again; unsaved and sub-agent runs file none; a ticket that
 * cannot be filed never fails the run. The scheduler keeps the reports in run
 * history.
 */
import type { SharedState } from '@/backend/execution/flow/types';
import type { Ticket } from '@/shared/types/ticket';
import type { ProblemReport } from '@/shared/types/execution/problemReport';

const store = new Map<string, Ticket>();
jest.mock('@/backend/services/enduringAgents/runtimeLock', () => ({
  withPersonaRuntimeLock: async (_id: string, task: (lock: { assertOwned(): Promise<void> }) => Promise<unknown>) =>
    task({ assertOwned: async () => undefined }),
}));
jest.mock('@/utils/storage/backend', () => ({
  assertSafeCollectionId: () => undefined,
  readCollectionItems: jest.fn(async function* (_c: string, ids: Iterable<string> = store.keys()) {
    for (const id of ids) yield { id, item: store.get(id) };
  }),
  loadCollectionItem: jest.fn(async (_c: string, id: string, fallback: unknown) => store.get(id) ?? fallback),
  saveCollectionItem: jest.fn(async (collection: string, id: string, value: Ticket) => { store.set(id, value); tellStoredChange(collection, id, value); }),
  deleteCollectionItem: jest.fn(async (collection: string, id: string) => { store.delete(id); tellStoredChange(collection, id); }),
}));

import { fileProblemReportTicket, problemTicketMessage, PROBLEM_REPORT_TICKET_LABEL } from '@/backend/execution/flow/problemReportTickets';
import { PROBLEM_REPORT_KINDS, problemReportsForHistory } from '@/shared/types/execution/problemReport';
import { ticketService } from '@/backend/services/ticket';
import type { Translator } from '@/frontend/i18n';
import { translate } from '@/frontend/i18n/messages';
import { ticketText } from '@/frontend/utils/ticketText';
import { tellStoredChange } from '@/utils/storage/storedChanges';
import { DEFAULT_WORKSPACE } from '@/utils/workspace';
import { forgetCachedWorkspace } from '@/utils/workspaceCaches';

const report = (overrides: Partial<ProblemReport> = {}): ProblemReport => ({
  kind: 'credential', detail: 'The mail server refused the sign-in.', canContinue: false,
  nodeId: 'mailer', reportedAt: '2026-12-11T09:00:00.000Z', count: 1, ...overrides,
});

const scheduledRun = (reports: ProblemReport[]): SharedState => ({
  conversationId: 'conv-1', flowId: 'flow-1', statisticsFlowName: 'Inbox sorter', source: 'schedule',
  problemReports: reports, messages: [],
} as unknown as SharedState);

beforeEach(() => {
  store.clear();
  forgetCachedWorkspace(DEFAULT_WORKSPACE);
});

describe('problem report tickets', () => {
  it('a scheduled run with a failing sign-in files one ticket linked to its conversation', async () => {
    await fileProblemReportTicket(scheduledRun([report()]));
    const tickets = [...store.values()];
    expect(tickets).toHaveLength(1);
    expect(tickets[0]).toMatchObject({
      conversationId: 'conv-1', flowId: 'flow-1', nodeId: 'mailer', status: 'open', source: 'host',
      title: 'Problem in Inbox sorter',
      labels: [PROBLEM_REPORT_TICKET_LABEL, 'credential'],
    });
    expect(tickets[0].message).toContain('Sign-in or key · it could not go on: The mail server refused the sign-in.');
  });

  it('stores what happened, so the page can say it in any language; the saved text is the English of the page (#2020)', async () => {
    const english: Translator = (key, values) => translate('en', key, values);
    const reports = PROBLEM_REPORT_KINDS.map((kind, index) => report({ kind, count: index + 1, canContinue: index % 2 === 0 }));
    await fileProblemReportTicket({ ...scheduledRun(reports), problemReportsLeftOut: 2 } as SharedState);
    await fileProblemReportTicket({ ...scheduledRun([report()]), conversationId: 'conv-2', statisticsFlowName: undefined } as SharedState);
    const [named, unnamed] = [...store.values()];
    expect(named.event).toEqual({ kind: 'problem-report', agent: 'Inbox sorter', reports, leftOut: 2 });
    expect(unnamed.event).toEqual({ kind: 'problem-report', reports: [report()] });
    for (const { title, message, ...ticket } of [named, unnamed]) {
      expect(ticketText({ ...ticket, message: '' }, english)).toEqual({ title, message });
    }
  });

  it('a ticket filed before events were stored gets one with the next report', async () => {
    await fileProblemReportTicket(scheduledRun([report()]));
    const [first] = store.values();
    const { event: _event, ...before } = first;
    store.set(first.id, before);
    await fileProblemReportTicket(scheduledRun([report({ detail: 'Still refused.' })]));
    expect(store.get(first.id)?.event).toMatchObject({ reports: [{ detail: 'Still refused.' }] });
  });

  it('shows the text somebody gave the ticket afterwards, and keeps the event when only the status changes', async () => {
    await fileProblemReportTicket(scheduledRun([report()]));
    const [{ id }] = store.values();
    await ticketService.updateTicket(id, { status: 'done' });
    expect(store.get(id)?.event).toBeDefined();
    await ticketService.updateTicket(id, { message: 'I am on it.' });
    expect(store.get(id)).toMatchObject({ message: 'I am on it.' });
    expect(store.get(id)?.event).toBeUndefined();
  });

  it('reporting again rewrites and reopens the same ticket instead of filing another', async () => {
    await fileProblemReportTicket(scheduledRun([report()]));
    const [first] = store.values();
    await ticketService.updateTicket(first.id, { status: 'done' });
    await fileProblemReportTicket(scheduledRun([report({ count: 2 }), report({ kind: 'tool_failure', detail: 'search returned nothing', canContinue: true })]));
    const tickets = [...store.values()];
    expect(tickets).toHaveLength(1);
    expect(tickets[0]).toMatchObject({ id: first.id, status: 'open' });
    expect(tickets[0].message).toContain('2 times');
    expect(tickets[0].message).toContain('Tool failed · it went on: search returned nothing');
  });

  it('files nothing for unsaved runs, sub-agent runs or runs without reports', async () => {
    await fileProblemReportTicket({ ...scheduledRun([report()]), ephemeral: true } as SharedState);
    await fileProblemReportTicket({ ...scheduledRun([report()]), parentRunId: 'parent' } as SharedState);
    await fileProblemReportTicket(scheduledRun([]));
    expect(store.size).toBe(0);
  });

  it('never fails the run when no ticket can be filed', async () => {
    const spy = jest.spyOn(ticketService, 'upsertConversationTicket').mockRejectedValueOnce(new Error('disk full'));
    await expect(fileProblemReportTicket(scheduledRun([report()]))).resolves.toBeUndefined();
    spy.mockResolvedValueOnce({ success: false, error: 'Open ticket limit reached.' });
    await expect(fileProblemReportTicket(scheduledRun([report()]))).resolves.toBeUndefined();
    spy.mockRestore();
  });

  it('keeps the ticket text within the ticket size and says how many problems were left out', () => {
    const many = Array.from({ length: 20 }, (_, index) => report({ detail: `${'x'.repeat(400)} ${index}` }));
    const text = problemTicketMessage(many, 3);
    expect(text.length).toBeLessThanOrEqual(4000);
    expect(problemTicketMessage([report()], 3)).toContain('Other problems not listed: 3');
  });

  it('run history keeps every report with a shorter detail', () => {
    const [kept] = problemReportsForHistory([report({ detail: 'y'.repeat(900), systemDetail: { kind: 'unanswered_question', asked: 'y'.repeat(900) } })]);
    expect(kept.detail).toHaveLength(501);
    expect(kept).toMatchObject({ kind: 'credential', count: 1, systemDetail: { kind: 'unanswered_question', asked: `${'y'.repeat(500)}…` } });
  });
});
