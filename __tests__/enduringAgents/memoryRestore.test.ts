import { NextRequest } from 'next/server';

import { POST as restoreRoute } from '@/app/v1/personas/[personaId]/memories/[memoryId]/restore/route';
import { GET as readSettings, PATCH as changeSettings } from '@/app/v1/personas/memory-settings/route';
import { claimNextPersonaActivity, enqueuePersonaMailboxItem } from '@/backend/services/enduringAgents';
import { correctMemory, forgetMemory, getPersonaMemory, storeMemoryCandidate } from '@/backend/services/enduringAgents/memoryKernel';
import { sweepMemoryCandidates } from '@/backend/services/enduringAgents/memoryLifecycle';
import type { CreateMemoryItemInput } from '@/shared/types/enduringAgent';
import { runWithWorkspace } from '@/utils/workspace';

import { createPersonaFromRole } from './fixtures/personaFactory';

const DAY_MS = 24 * 60 * 60 * 1000;
let sequence = 0;

jest.mock('@/app/api/_workspace', () => ({ withWorkspaceRoute: (handler: unknown) => handler }));

function withPersona(task: (personaId: string) => Promise<void>): Promise<void> {
  sequence += 1;
  return runWithWorkspace(`memory-restore-${process.pid}-${sequence}`, async () => {
    const { persona } = await createPersonaFromRole({ name: 'Mnemo', idempotencyKey: 'memory-restore' });
    await task(persona.id);
  });
}

function note(personaId: string, trust: CreateMemoryItemInput['trust']): CreateMemoryItemInput {
  return {
    personaId, trust, kind: 'semantic', scope: 'persona', content: 'The office opens at eight.',
    confidence: 0.8, importance: 0.7, sourceRefs: [{ kind: trust === 'explicit_user' ? 'user_statement' : 'conversation', id: 'one', observedAt: Date.now() }],
  };
}

function request(path: string, method: string, body?: unknown): NextRequest {
  return new NextRequest(`http://localhost:4200/v1/personas/${path}`, {
    method,
    headers: { host: 'localhost:4200', 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function bringBack(personaId: string, memoryId: string, body?: unknown) {
  const response = await restoreRoute(
    request(`${personaId}/memories/${memoryId}/restore`, 'POST', body),
    { params: Promise.resolve({ personaId, memoryId }) },
  );
  expect(response.status).toBe(200);
  return getPersonaMemory(personaId, memoryId);
}

describe('bringing back a forgotten note', () => {
  it('remembers a note whose time ran out from now on, also while the agent works', () => withPersona(async (personaId) => {
    const { id } = await storeMemoryCandidate(note(personaId, 'model_inference'));
    await sweepMemoryCandidates(Date.now() + 30 * DAY_MS);
    expect(await getPersonaMemory(personaId, id)).toMatchObject({ status: 'forgotten', lifecycleReason: 'expired' });
    await enqueuePersonaMailboxItem({
      personaId, idempotencyKey: 'work', kind: 'assignment',
      source: { kind: 'assignment', sourceId: 'work' }, summary: 'Work',
    });
    expect(await claimNextPersonaActivity({ personaId, ttlMs: 30_000 })).not.toBeNull();

    const back = await bringBack(personaId, id);
    expect(back.status).toBe('active');
    expect(back.lifecycleReason).toBeUndefined();
    await sweepMemoryCandidates(Date.now() + 60 * DAY_MS);
    expect((await getPersonaMemory(personaId, id)).status).toBe('active');
  }));

  it('puts a suggestion back among those to check when its removal is undone', () => withPersona(async (personaId) => {
    const waiting = await storeMemoryCandidate(note(personaId, 'model_inference'));
    await forgetMemory(personaId, waiting.id);
    const back = await bringBack(personaId, waiting.id, { toReview: true });
    expect(back.status).toBe('candidate');
    expect(back.expiresAt).toBeGreaterThanOrEqual(waiting.expiresAt!);
  }));

  it('keeps both notes when one that was replaced comes back', () => withPersona(async (personaId) => {
    const first = await storeMemoryCandidate({ ...note(personaId, 'explicit_user'), status: 'active' });
    const second = await correctMemory(personaId, first.id, {
      content: 'The office opens at nine.', expectedUpdatedAt: first.updatedAt,
      sourceRefs: [{ kind: 'user_statement', id: 'said', observedAt: Date.now() }],
    });
    expect((await getPersonaMemory(personaId, first.id)).status).toBe('superseded');

    expect((await bringBack(personaId, first.id)).status).toBe('active');
    const replacement = await getPersonaMemory(personaId, second.id);
    expect(replacement.status).toBe('active');
    expect(replacement.supersedes).toBeUndefined();
  }));

  it('never turns text from outside into something the agent knows', () => withPersona(async (personaId) => {
    const { id } = await storeMemoryCandidate(note(personaId, 'external_untrusted'));
    await forgetMemory(personaId, id);
    expect((await bringBack(personaId, id)).status).toBe('candidate');
  }));
});

describe('confirming by itself what came up in several chats', () => {
  it('is off until a person switches it on', () => withPersona(async () => {
    const read = async () => (await readSettings(request('memory-settings', 'GET'))).json();
    expect(await read()).toEqual({ autoPromoteEnabled: false });
    const changed = await changeSettings(request('memory-settings', 'PATCH', { autoPromoteEnabled: true }));
    expect(await changed.json()).toEqual({ autoPromoteEnabled: true });
    expect(await read()).toEqual({ autoPromoteEnabled: true });
    expect((await changeSettings(request('memory-settings', 'PATCH', { autoPromoteEnabled: 'yes' }))).status).toBe(400);
  }));
});
