import { promises as fs } from 'fs';
import { NextRequest } from 'next/server';

import { DELETE as reopenRoute, POST as decideRoute } from '@/app/v1/personas/[personaId]/memories/[memoryId]/resolve-conflict/route';
import { GET as copiesRoute } from '@/app/v1/personas/[personaId]/memories/copies/route';
import { POST as restoreRoute } from '@/app/v1/personas/[personaId]/memories/[memoryId]/restore/route';
import { GET as readSettings, PATCH as changeSettings } from '@/app/v1/personas/memory-settings/route';
import { claimNextPersonaActivity, enqueuePersonaMailboxItem } from '@/backend/services/enduringAgents';
import {
  activateMemory,
  correctMemory,
  forgetMemory,
  getPersonaMemory,
  listNotesInUse,
  pinMemoryToCore,
  startReviewTime,
  storeMemoryCandidate,
} from '@/backend/services/enduringAgents/memoryKernel';
import { getPersona, saveMemoryItems } from '@/backend/services/enduringAgents/store';
import { sweepMemoryCandidates } from '@/backend/services/enduringAgents/memoryLifecycle';
import type { CreateMemoryItemInput, MemoryItem } from '@/shared/types/enduringAgent';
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
  return await response.json() as MemoryItem;
}

const known = (personaId: string, content: string) => (
  storeMemoryCandidate({ ...note(personaId, 'explicit_user'), content, status: 'active' })
);

async function contradiction(personaId: string) {
  const left = await known(personaId, 'The office opens at eight.');
  const right = await known(personaId, 'The office opens at nine.');
  await saveMemoryItems(personaId, [
    { ...left, conflictsWith: [right.id], updatedAt: left.updatedAt + 1 },
    { ...right, conflictsWith: [left.id], updatedAt: right.updatedAt + 1 },
  ]);
  return { left, right };
}

async function decide(personaId: string, memoryId: string, counterpartId: string, action: string): Promise<string> {
  const response = await decideRoute(
    request(`${personaId}/memories/${memoryId}/resolve-conflict`, 'POST', { counterpartId, action, reason: 'Asked' }),
    { params: Promise.resolve({ personaId, memoryId }) },
  );
  expect(response.status).toBe(200);
  return (await response.json()).resolutionId;
}

async function takeBack(personaId: string, memoryId: string, resolutionId: string): Promise<void> {
  const response = await reopenRoute(
    request(`${personaId}/memories/${memoryId}/resolve-conflict`, 'DELETE', { resolutionId }),
    { params: Promise.resolve({ personaId, memoryId }) },
  );
  expect(response.status).toBe(200);
}

const alwaysInMind = async (personaId: string) => (await getPersona(personaId))?.coreMemoryItemIds ?? [];

describe('bringing back a forgotten note', () => {
  it('remembers a note whose time ran out from now on, also while the agent works', () => withPersona(async (personaId) => {
    const { id } = await storeMemoryCandidate(note(personaId, 'model_inference'));
    await startReviewTime(personaId, [id]);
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
    expect(back.expiresAt).toBeGreaterThan(Date.now());
  }));

  it('puts an earlier text in the place of the later one, also among the notes always in mind', () => withPersona(async (personaId) => {
    const first = await known(personaId, 'The office opens at eight.');
    await pinMemoryToCore(personaId, first.id);
    const second = await correctMemory(personaId, first.id, {
      content: 'The office opens at nine.', expectedUpdatedAt: first.updatedAt,
      sourceRefs: [{ kind: 'user_statement', id: 'said', observedAt: Date.now() }],
    });
    expect((await getPersonaMemory(personaId, first.id)).status).toBe('superseded');

    const back = await bringBack(personaId, first.id);
    expect(back).toMatchObject({ status: 'active', content: 'The office opens at eight.' });
    expect((await getPersonaMemory(personaId, second.id)).status).toBe('superseded');
    expect(await alwaysInMind(personaId)).toEqual([back.id]);

    const undone = await bringBack(personaId, second.id);
    expect(undone).toMatchObject({ status: 'active', content: 'The office opens at nine.' });
    expect((await getPersonaMemory(personaId, back.id)).status).toBe('superseded');
    expect(await alwaysInMind(personaId)).toEqual([undone.id]);
  }));

  it('never turns text from outside into something the agent knows', () => withPersona(async (personaId) => {
    const { id } = await storeMemoryCandidate(note(personaId, 'external_untrusted'));
    await forgetMemory(personaId, id);
    expect((await bringBack(personaId, id)).status).toBe('candidate');
  }));
});

describe('correcting a note while the disk gets full', () => {
  it('leaves everything as it was, and works once there is room again', () => withPersona(async (personaId) => {
    const first = await known(personaId, 'The office opens at eight.');
    await pinMemoryToCore(personaId, first.id);
    const correct = () => correctMemory(personaId, first.id, {
      content: 'The office opens at nine.', sourceRefs: [{ kind: 'user_statement', id: 'said', observedAt: Date.now() }],
    });
    const open = fs.open.bind(fs);
    const isFull = jest.spyOn(fs, 'open').mockImplementation(async (file, flags, mode) => {
      if (flags === 'wx' && String(file).includes(first.id)) throw Object.assign(new Error('full'), { code: 'ENOSPC' });
      return open(file, flags, mode);
    });
    await expect(correct()).rejects.toThrow('full');
    isFull.mockRestore();
    expect((await listNotesInUse(personaId)).map(({ content }) => content)).toEqual(['The office opens at eight.']);
    expect(await alwaysInMind(personaId)).toEqual([first.id]);

    const second = await correct();
    expect((await listNotesInUse(personaId)).map(({ content }) => content)).toEqual(['The office opens at nine.']);
    expect(await alwaysInMind(personaId)).toEqual([second.id]);
  }));
});

describe('taking back a decision between two notes', () => {
  it.each(['keep_left', 'keep_right', 'keep_both'])('opens the question again after %s, so it can be decided anew', (action) => withPersona(async (personaId) => {
    const { left, right } = await contradiction(personaId);
    await pinMemoryToCore(personaId, right.id);
    await pinMemoryToCore(personaId, left.id);
    const before = await alwaysInMind(personaId);

    await takeBack(personaId, left.id, await decide(personaId, left.id, right.id, action));

    for (const [id, other] of [[left.id, right.id], [right.id, left.id]]) {
      const item = await getPersonaMemory(personaId, id);
      expect(item).toMatchObject({ status: 'active', conflictsWith: [other] });
      expect(item.supersedes).toBeUndefined();
      expect(item.conflictResolutions).toBeUndefined();
    }
    expect(await alwaysInMind(personaId)).toEqual(before);

    await decide(personaId, right.id, left.id, 'keep_left');
    expect((await getPersonaMemory(personaId, left.id)).status).toBe('superseded');
  }));

  it('happens too when the dropped note is brought back, also after the kept one was corrected', () => withPersona(async (personaId) => {
    const { left, right } = await contradiction(personaId);
    await decide(personaId, left.id, right.id, 'keep_left');
    const kept = await correctMemory(personaId, left.id, {
      content: 'The office opens at half past eight.',
      sourceRefs: [{ kind: 'user_statement', id: 'said', observedAt: Date.now() }],
    });

    expect(await bringBack(personaId, right.id)).toMatchObject({ id: right.id, status: 'active', conflictsWith: [kept.id] });
    expect(await getPersonaMemory(personaId, kept.id)).toMatchObject({ status: 'active', conflictsWith: [right.id] });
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

it('names the notes that say the same, the one that says the most first, and leaves out forgotten ones', () => withPersona(async (personaId) => {
  const short = await known(personaId, 'Hollmann Mill delivers flour.');
  const full = await known(personaId, 'Hollmann Mill delivers flour on Tuesdays.');
  await known(personaId, 'The bakery has three ovens.');
  const copies = async (id: string) => {
    const response = await copiesRoute(request(`${id}/memories/copies`, 'GET'), { params: Promise.resolve({ personaId: id }) });
    return { status: response.status, body: await response.json() };
  };
  expect(await copies(personaId)).toMatchObject({ status: 200, body: { groups: [[{ id: full.id, content: full.content }, { id: short.id }]] } });
  await forgetMemory(personaId, short.id);
  expect(await copies(personaId)).toEqual({ status: 200, body: { groups: [] } });
  expect((await copies('no agent')).status).toBe(404);
}));

describe('what the agent concluded and what is always in mind', () => {
  /** Counts because it came up in several chats; nobody has looked at it. */
  const concluded = async (personaId: string) => {
    const suggestion = await storeMemoryCandidate({ ...note(personaId, 'model_inference'), content: 'The office opens at nine.' });
    const { expiresAt: _never, ...rest } = suggestion;
    await saveMemoryItems(personaId, [{ ...rest, status: 'active', updatedAt: suggestion.updatedAt + 1 }]);
    return suggestion.id;
  };

  it('is there once the person marks it as important, and they stand for it from then on', () => withPersona(async (personaId) => {
    const id = await concluded(personaId);
    expect((await pinMemoryToCore(personaId, id)).map((item) => item.id)).toContain(id);
    expect((await getPersonaMemory(personaId, id)).reviewedAt).toEqual(expect.any(Number));
  }));

  it('takes the place of an important note when the person decides for it', () => withPersona(async (personaId) => {
    const id = await concluded(personaId);
    const mine = await known(personaId, 'The office opens at eight.');
    await saveMemoryItems(personaId, [{ ...await getPersonaMemory(personaId, mine.id), conflictsWith: [id], updatedAt: mine.updatedAt + 2 }]);
    await pinMemoryToCore(personaId, mine.id);
    await decide(personaId, id, mine.id, 'keep_left');
    expect(await alwaysInMind(personaId)).toContain(id);
  }));

  it('is there when the person keeps the correction of an important note', () => withPersona(async (personaId) => {
    const mine = await known(personaId, 'The office opens at eight.');
    await pinMemoryToCore(personaId, mine.id);
    const before = await alwaysInMind(personaId);
    const { id } = await storeMemoryCandidate({ ...note(personaId, 'model_inference'), content: 'The office opens at ten.', supersedes: [mine.id] });
    await activateMemory(personaId, id);
    expect(await alwaysInMind(personaId)).toEqual(before.map((important) => important === mine.id ? id : important));
  }));
});
