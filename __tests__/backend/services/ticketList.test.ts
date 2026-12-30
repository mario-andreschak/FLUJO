/**
 * @jest-environment node
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Ticket } from '@/shared/types/ticket';
import { waitUntil } from '../../helpers/waitFor';

let root: string;
const before = process.env.FLUJO_DATA_DIR;
const inTickets = (...parts: string[]) => path.join(root, 'workspaces', 'default-workspace', 'db', 'tickets', ...parts);

function start() {
  jest.resetModules();
  const memory = globalThis as unknown as Record<string, unknown>;
  for (const name of ['__flujoCollectionIndexes', '__flujoUnsavedIndexes', '__flujoStoredChangeListeners']) delete memory[name];
  return {
    ...jest.requireActual<typeof import('@/backend/services/ticket')>('@/backend/services/ticket'),
    ...jest.requireActual<typeof import('@/utils/storage/backend')>('@/utils/storage/backend'),
    ...jest.requireActual<typeof import('@/utils/storage/folderIndex')>('@/utils/storage/folderIndex'),
  };
}
let flujo: ReturnType<typeof start>;

const ticketOf = (id: string, ticket: Partial<Ticket> = {}): Ticket =>
  ({ id, message: 'seeded', labels: [], status: 'open', createdAt: 1, updatedAt: 1, ...ticket });
const save = (id: string, ticket?: Partial<Ticket>) => flujo.saveCollectionItem('tickets', id, ticketOf(id, ticket));
const list = async (...query: Parameters<typeof flujo.ticketService.listTickets>) =>
  (await flujo.ticketService.listTickets(...query)).items.map(({ id }) => id);

/** Which tickets were opened since. */
function opened() {
  const reads = jest.spyOn(fs, 'readFile');
  return () => reads.mock.calls.map(([file]) => String(file)).filter((file) => file.startsWith(inTickets())).map((file) => path.basename(file, '.json'));
}

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-tickets-'));
  process.env.FLUJO_DATA_DIR = root;
  flujo = start();
});
afterEach(async () => {
  jest.restoreAllMocks();
  await flujo.saveIndexesNow();
  if (before === undefined) delete process.env.FLUJO_DATA_DIR;
  else process.env.FLUJO_DATA_DIR = before;
  await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

it('shows the newest first and says how many there are', async () => {
  await save('a', { createdAt: 1 });
  await save('b', { createdAt: 3 });
  await save('c', { createdAt: 2 });
  const page = await flujo.ticketService.listTickets({ limit: 2 });
  expect(page.items.map(({ id }) => id)).toEqual(['b', 'c']);
  expect(page).toMatchObject({ total: 3, hasMore: true });
  expect(await flujo.ticketService.listTickets({ limit: 2, offset: 2 })).toMatchObject({ items: [{ id: 'a' }], hasMore: false });
});

it('opens only the tickets it shows, and follows every save and delete', async () => {
  for (let number = 1; number <= 20; number++) await save(`ticket${number}`, { createdAt: number });
  await list({ limit: 1 });
  const since = opened();
  expect(await flujo.ticketService.listTickets({ status: 'open', limit: 4 })).toMatchObject({ total: 20, hasMore: true });
  expect(since()).toEqual(['ticket20', 'ticket19', 'ticket18', 'ticket17']);

  await save('ticket20', { createdAt: 20, status: 'done' });
  await flujo.deleteCollectionItem('tickets', 'ticket19');
  expect(await flujo.ticketService.listTickets({ status: 'open', limit: 1 })).toMatchObject({ total: 18, items: [{ id: 'ticket18' }] });
});

it('opens only the tickets it shows after a start, too, and finds what changed meanwhile (#2119)', async () => {
  for (let number = 1; number <= 20; number++) await save(`ticket${number}`, { createdAt: number });
  await list({ limit: 1 });
  await flujo.saveIndexesNow();
  await fs.writeFile(inTickets('put-there.json'), JSON.stringify(ticketOf('put-there', { createdAt: 100 })));
  await fs.unlink(inTickets('ticket20.json'));

  flujo = start();
  const since = opened();
  expect(await flujo.ticketService.listTickets({ limit: 2 })).toMatchObject({ total: 20 });
  await waitUntil(async () => (await list({ limit: 2 })).join() === 'put-there,ticket19');
  expect(['put-there', 'ticket20', 'ticket19', 'ticket18']).toEqual(expect.arrayContaining(since()));
  expect((await flujo.ticketService.listTickets()).total).toBe(20);
});

it('looks for a status, a label and a text', async () => {
  await save('open1', { labels: ['ops'], message: 'restart the worker' });
  await save('done1', { status: 'done', labels: ['ux'], message: 'polish the header', title: 'Header' });
  expect(await list({ status: 'open' })).toEqual(['open1']);
  expect(await list({ label: 'OPS' })).toEqual(['open1']);
  expect(await list({ search: 'header' })).toEqual(['done1']);
  expect(await list({ search: 'nothing-here' })).toEqual([]);
});

it('looks through the texts the caller shows its reader (#2020)', async () => {
  await save('own', { message: 'A run failed', event: { kind: 'saved-values-damaged', file: 'x' } });
  const german = (ticket: Ticket) => [ticket.event && 'Ein Lauf ist gescheitert'];
  expect(await list({ search: 'EIN LAUF' }, german)).toEqual(['own']);
  expect(await list({ search: 'a run' }, german)).toEqual([]);
});

it('leaves out what is not a ticket', async () => {
  await save('good');
  await save('bad-id', { id: '../escape' });
  await save('no-message', { message: undefined });
  await fs.writeFile(inTickets('broken.json'), '{');
  expect(await flujo.ticketService.listTickets()).toMatchObject({ items: [{ id: 'good' }], total: 1 });
});

it('answers with a list when there is no ticket', async () => {
  await expect(flujo.ticketService.listTickets()).resolves.toEqual({ items: [], total: 0, hasMore: false });
});
