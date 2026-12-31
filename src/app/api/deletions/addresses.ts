import { NextRequest } from 'next/server';
import { changeFlowsTogether } from '@/backend/services/flow/personaOwnedFlows';
import type { Hands, ThingOutcome } from '@/backend/services/trash/deletions';
import { refusalOf, type Refusal } from '@/shared/refusal';
import { DELETABLE_KINDS, type DeletableKind, type ThingToDelete } from '@/shared/types/deletion';
import { readDeletedHeader, type DeletedAnswer, type TrashEntry } from '@/shared/types/trash';

type Address = (request: NextRequest) => Promise<Response>;

interface Deletable {
  path: string;
  at: (id: string) => Promise<Address>;
  answer: (response: Response) => Promise<DeletedAnswer | undefined> | DeletedAnswer | undefined;
}

const inHeader = (response: Response) => readDeletedHeader(response.headers);
const asEntry = async (response: Response) => {
  const { id, counts } = await response.json() as TrashEntry;
  return { trashId: id, restingAutomations: counts?.automations, stoppedChats: counts?.stoppedChats };
};

/** Each thing is deleted through the address of its kind, so what holds for one also holds for one of many. */
const ADDRESSES: Record<DeletableKind, Deletable> = {
  agent: {
    path: '/api/flow/',
    at: async (id) => {
      const { DELETE } = await import('../flow/[id]/route');
      return (request) => DELETE(request, { params: Promise.resolve({ id }) });
    },
    answer: inHeader,
  },
  'agent-with-memory': {
    path: '/v1/personas/',
    at: async (personaId) => {
      const { DELETE } = await import('../../v1/personas/[personaId]/route');
      return (request) => DELETE(request, { params: Promise.resolve({ personaId }) });
    },
    answer: asEntry,
  },
  'unfinished-agent': {
    path: '/v1/persona-drafts/',
    at: async (draftId) => {
      const { DELETE } = await import('../../v1/persona-drafts/[draftId]/route');
      return (request) => DELETE(request, { params: Promise.resolve({ draftId }) });
    },
    answer: asEntry,
  },
  automation: {
    path: '/api/planned-executions/',
    at: async (id) => {
      const { DELETE } = await import('../planned-executions/[id]/route');
      return (request) => DELETE(request, { params: Promise.resolve({ id }) });
    },
    answer: async (response) => {
      const { undoId } = await response.json() as { undoId?: string };
      return undoId ? { trashId: undoId } : undefined;
    },
  },
  app: {
    path: '/api/mcp/servers/',
    at: async (name) => {
      const { DELETE } = await import('../mcp/servers/[name]/route');
      return (request) => DELETE(request, { params: Promise.resolve({ name }) });
    },
    answer: async (response) => (await response.json() as { deleted?: DeletedAnswer }).deleted,
  },
  ai: {
    path: '/api/model/',
    at: async (id) => {
      const { DELETE } = await import('../model/[id]/route');
      return (request) => DELETE(request, { params: Promise.resolve({ id }) });
    },
    answer: inHeader,
  },
};

const isDeletableKind = (kind: unknown): kind is DeletableKind => DELETABLE_KINDS.some((known) => known === kind);

export function isThingToDelete(value: unknown): value is ThingToDelete {
  const { kind, id, name } = (value ?? {}) as Partial<ThingToDelete>;
  return isDeletableKind(kind) && typeof id === 'string' && id !== '' && typeof name === 'string';
}

/** The same caller, in the same workspace, at another address. */
function requestTo(request: Request, method: string, path: string): NextRequest {
  const base = new URL(request.url);
  const url = new URL(path, base);
  url.search = base.search;
  const headers = new Headers(request.headers);
  for (const ofBody of ['content-length', 'content-type', 'transfer-encoding']) headers.delete(ofBody);
  return new NextRequest(url, { method, headers });
}

const refusalIn = async (response: Response) => refusalOf(await response.json().catch(() => undefined), `HTTP ${response.status}`);

const deleteThingFor = (request: Request) => async ({ kind, id }: ThingToDelete): Promise<ThingOutcome> => {
  const { path, at, answer } = ADDRESSES[kind];
  const response = await (await at(id))(requestTo(request, 'DELETE', path + encodeURIComponent(id)));
  if (response.status === 404) return {};
  return response.ok ? { deleted: await answer(response) } : { reason: await refusalIn(response) };
};

const restoreFor = (request: Request) => async (trashId: string): Promise<Refusal | undefined> => {
  const { POST } = await import('../trash/[id]/restore/route');
  const response = await POST(
    requestTo(request, 'POST', `/api/trash/${encodeURIComponent(trashId)}/restore`),
    { params: Promise.resolve({ id: trashId }) },
  );
  return response.ok ? undefined : refusalIn(response);
};

export const handsOf = (request: Request): Hands => ({
  remove: deleteThingFor(request), restore: restoreFor(request), agentsTogether: changeFlowsTogether,
});

export const localHandsOfWorkspace = (workspace: string): Hands =>
  handsOf(new Request(`http://localhost/api/deletions?workspace=${encodeURIComponent(workspace)}`, { headers: { host: 'localhost' } }));
