/**
 * Memory candidate lifecycle: expiry stamping, sweep expiry, review protection,
 * and the auto-promotion feature gate.
 * Issue 452, PR A (candidate lifecycle).
 */

import { promises as fs } from 'fs';
import path from 'path';

import {
  claimNextPersonaActivity,
  completePersonaActivity,
  routePersonaMailboxItem,
} from '@/backend/services/enduringAgents';
import { ENDURING_AGENT_COLLECTIONS } from '@/backend/services/enduringAgents/collections';
import { saveIndexedCollectionItem } from '@/backend/services/enduringAgents/indexing';
import {
  activateMemory,
  getPersonaMemory,
  resolveMemoryConflict,
  searchPersonaMemory,
  storeMemoryCandidate,
} from '@/backend/services/enduringAgents/memoryKernel';
import { sweepMemoryCandidates } from '@/backend/services/enduringAgents/memoryLifecycle';
import {
  getMemorySettings,
  setMemorySettings,
} from '@/backend/services/enduringAgents/memorySettings';
import { _clearPersonaRecordCache } from '@/backend/services/enduringAgents/personaRecordCache';
import {
  getPersona,
  listMemoryItems,
  saveMemoryItem,
  saveMemoryItems,
  updatePersona,
} from '@/backend/services/enduringAgents/store';
import {
  ENDURING_AGENT_SCHEMA_VERSION,
  type CreateMemoryItemInput,
  type MemoryItem,
} from '@/shared/types/enduringAgent';
import { getWorkspaceDbDir, runWithWorkspace } from '@/utils/workspace';

import { createPersonaFromRole } from './fixtures/personaFactory';

let mockBeforeMutation: (() => Promise<void>) | undefined;
jest.mock('@/backend/services/enduringAgents/domainMutation', () => {
  const actual = jest.requireActual('@/backend/services/enduringAgents/domainMutation');
  return {
    ...actual,
    withPersonaDomainMutation: async (...args: unknown[]) => {
      await mockBeforeMutation?.();
      return actual.withPersonaDomainMutation(...args);
    },
  };
});

const DAY_MS = 24 * 60 * 60 * 1000;

let workspaceSequence = 0;

/**
 * Each test gets its own workspace AND its own Persona created inside it.
 * The Persona must be created within the same workspace the test runs in:
 * Persona records are workspace-scoped, so a Persona seeded in a different
 * workspace is simply absent here.
 */
function inFreshWorkspace<T>(
  task: (personaId: string) => Promise<T>,
): Promise<T> {
  workspaceSequence += 1;
  return runWithWorkspace(
    `memory-lifecycle-${process.pid}-${workspaceSequence}`,
    async () => {
      const { persona } = await createPersonaFromRole({
        name: 'Mnemo',
        idempotencyKey: 'memory-lifecycle',
      });
      return task(persona.id);
    },
  );
}

/** A user-attested candidate: activatable without a model-review exception. */
function userCandidate(
  personaId: string,
  overrides: Partial<CreateMemoryItemInput> = {},
): CreateMemoryItemInput {
  return {
    personaId,
    kind: 'semantic',
    scope: 'persona',
    content: 'The release branch is stable.',
    confidence: 0.8,
    importance: 0.7,
    sourceRefs: [{ kind: 'user_statement', id: 'user-1', observedAt: Date.now() }],
    trust: 'explicit_user',
    ...overrides,
  } as CreateMemoryItemInput;
}

describe('memory candidate lifecycle', () => {
  describe('candidate expiry stamping', () => {
    it('stamps an expiry derived from the workspace candidate-expiry setting', async () => {
      await inFreshWorkspace(async (personaId) => {
        const before = Date.now();
        const candidate = await storeMemoryCandidate(userCandidate(personaId));
        const after = Date.now();
        const settings = await getMemorySettings();

        expect(candidate.status).toBe('candidate');
        expect(candidate.expiresAt).toBeDefined();
        // The stamp is taken from the clock inside the write, so bound it by the
        // window the write actually ran in rather than a single sampled `now`.
        expect(candidate.expiresAt!).toBeGreaterThanOrEqual(
          before + settings.candidateExpiryDays * DAY_MS,
        );
        expect(candidate.expiresAt!).toBeLessThanOrEqual(
          after + settings.candidateExpiryDays * DAY_MS,
        );
      });
    });

    it('stamps no expiry when candidateExpiryDays is 0', async () => {
      await inFreshWorkspace(async (personaId) => {
        await setMemorySettings({ candidateExpiryDays: 0 });

        const candidate = await storeMemoryCandidate(userCandidate(personaId));

        expect(candidate.status).toBe('candidate');
        expect(candidate.expiresAt).toBeUndefined();
      });
    });
  });

  describe('review query', () => {
    it('returns only unreviewed, unexpired candidates in confidence-recency order', async () => {
      await inFreshWorkspace(async (personaId) => {
        const asOf = Date.UTC(2027, 1, 1);
        jest.useFakeTimers();
        try {
          await setMemorySettings({ candidateExpiryDays: 60 });
          jest.setSystemTime(asOf - 30 * DAY_MS);
          const olderHighConfidence = await storeMemoryCandidate(userCandidate(personaId, {
            content: 'older_high_confidence_review_candidate',
            confidence: 1,
          }));
          jest.setSystemTime(asOf);
          const fresh = await storeMemoryCandidate(userCandidate(personaId, {
            content: 'fresh_review_candidate',
            confidence: 0.6,
          }));
          const reviewed = await storeMemoryCandidate(userCandidate(personaId, {
            content: 'already_reviewed_candidate',
          }));
          await activateMemory(personaId, reviewed.id);
          await setMemorySettings({ candidateExpiryDays: 1 });
          jest.setSystemTime(asOf - 2 * DAY_MS);
          await storeMemoryCandidate(userCandidate(personaId, {
            content: 'expired_review_candidate',
          }));

          const results = await searchPersonaMemory(personaId, {
            order: 'review',
            statuses: ['active', 'candidate', 'forgotten'],
            asOf,
          });

          expect(results.map(result => result.item.id)).toEqual([
            fresh.id,
            olderHighConfidence.id,
          ]);
        } finally {
          jest.useRealTimers();
        }
      });
    });
  });

  describe('sweep', () => {
    it('expires an untouched candidate once its stamp has passed', async () => {
      await inFreshWorkspace(async (personaId) => {
        const candidate = await storeMemoryCandidate(userCandidate(personaId));
        expect(candidate.expiresAt).toBeDefined();

        const stats = await sweepMemoryCandidates(
          candidate.expiresAt! + 60 * 60 * 1000,
        );

        expect(stats.expired).toBe(1);
        const swept = await getPersonaMemory(personaId, candidate.id);
        expect(swept.status).toBe('forgotten');
        expect(swept.lifecycleReason).toBe('expired');
      });
    });

    it('leaves a candidate alone while its stamp is still in the future', async () => {
      await inFreshWorkspace(async (personaId) => {
        const candidate = await storeMemoryCandidate(userCandidate(personaId));

        const stats = await sweepMemoryCandidates(
          candidate.expiresAt! - 60 * 60 * 1000,
        );

        expect(stats.expired).toBe(0);
        const untouched = await getPersonaMemory(personaId, candidate.id);
        expect(untouched.status).toBe('candidate');
      });
    });

    it('never expires a candidate a human already reviewed', async () => {
      await inFreshWorkspace(async (personaId) => {
        const candidate = await storeMemoryCandidate(userCandidate(personaId));
        const expiresAt = candidate.expiresAt!;
        await activateMemory(personaId, candidate.id);

        const stats = await sweepMemoryCandidates(expiresAt + 365 * DAY_MS);

        expect(stats.expired).toBe(0);
        const reviewed = await getPersonaMemory(personaId, candidate.id);
        expect(reviewed.status).toBe('active');
      });
    });
  });

  describe('review tracking', () => {
    it('records reviewedAt when a human activates a candidate', async () => {
      await inFreshWorkspace(async (personaId) => {
        const before = Date.now();
        const candidate = await storeMemoryCandidate(userCandidate(personaId));
        expect(candidate.reviewedAt).toBeUndefined();

        const activated = await activateMemory(personaId, candidate.id);

        expect(activated.status).toBe('active');
        expect(activated.reviewedAt).toBeDefined();
        expect(activated.reviewedAt!).toBeGreaterThanOrEqual(before);
      });
    });
  });

  describe('28-day steady state', () => {
    it('keeps sustained unreviewed growth bounded while preserving reviewed memories', async () => {
      await inFreshWorkspace(async (personaId) => {
        const start = Date.UTC(2027, 0, 1);
        let unresolvedConflictId = '';
        jest.useFakeTimers();
        try {
          await setMemorySettings({ candidateExpiryDays: 7 });
          for (let day = 0; day < 28; day += 1) {
            const now = start + day * DAY_MS;
            jest.setSystemTime(now);
            const approved = await storeMemoryCandidate(userCandidate(personaId, {
              content: `human_${day.toString(36).repeat(20)}`,
              sourceRefs: [{ kind: 'user_statement', id: `approved-${day}`, observedAt: now }],
            }));
            await activateMemory(personaId, approved.id);
            const pending = await storeMemoryCandidate(userCandidate(personaId, {
              content: `pending_${(day + 100).toString(36).repeat(20)}`,
              sourceRefs: [{ kind: 'user_statement', id: `pending-${day}`, observedAt: now }],
              ...(day === 27 ? { conflictsWith: [approved.id] } : {}),
            }));
            if (day === 27) unresolvedConflictId = pending.id;
            await sweepMemoryCandidates(now);
          }

          const asOf = start + 27 * DAY_MS;
          const candidates = await searchPersonaMemory(personaId, {
            statuses: ['candidate'],
            asOf,
            limit: 200,
          });
          const active = await searchPersonaMemory(personaId, {
            statuses: ['active'],
            asOf,
            limit: 200,
          });
          expect(candidates.length).toBeLessThanOrEqual(7);
          expect(active).toHaveLength(28);
          const unresolved = await getPersonaMemory(personaId, unresolvedConflictId);
          expect(unresolved.status).toBe('candidate');
          expect(unresolved.conflictsWith).toHaveLength(1);
        } finally {
          jest.useRealTimers();
        }
      });
    }, 60_000);
  });

  describe('scheduled upkeep', () => {
    /** A note exactly as stored, without going through the write path. */
    function storedNote(personaId: string, id: string, overrides: Partial<MemoryItem> = {}): MemoryItem {
      return {
        schemaVersion: ENDURING_AGENT_SCHEMA_VERSION,
        id,
        personaId,
        kind: 'semantic',
        scope: 'persona',
        status: 'candidate',
        content: `Note ${id}`,
        confidence: 0.8,
        importance: 0.7,
        sourceRefs: [{ kind: 'user_statement', id: `source-${id}` }],
        trust: 'explicit_user',
        createdAt: 1,
        updatedAt: 1,
        ...overrides,
      };
    }

    async function secondPersona(): Promise<string> {
      return (await createPersonaFromRole({ name: 'Second', idempotencyKey: 'memory-lifecycle-second' })).persona.id;
    }

    it('expires overdue notes of every Persona when the scheduled call names none', async () => {
      await inFreshWorkspace(async (personaId) => {
        const otherId = await secondPersona();
        const first = await storeMemoryCandidate(userCandidate(personaId));
        const second = await storeMemoryCandidate(userCandidate(otherId));

        await sweepMemoryCandidates(second.expiresAt! + 1);

        expect((await getPersonaMemory(personaId, first.id)).status).toBe('forgotten');
        expect((await getPersonaMemory(otherId, second.id)).status).toBe('forgotten');
      });
    });

    it('reads and stores nothing while no note changed or is due', async () => {
      await inFreshWorkspace(async (personaId) => {
        const candidate = await storeMemoryCandidate(userCandidate(personaId));
        await sweepMemoryCandidates();
        _clearPersonaRecordCache();
        const read = jest.spyOn(fs, 'readFile');
        const open = jest.spyOn(fs, 'open');
        try {
          await sweepMemoryCandidates();
          await sweepMemoryCandidates(Date.now() + 23 * 60 * 60 * 1000);
          expect(read).not.toHaveBeenCalled();
          expect(open).not.toHaveBeenCalled();
          await sweepMemoryCandidates(Date.now() + 25 * 60 * 60 * 1000);
          expect(read.mock.calls.map(([file]) => String(file)).filter(file => file.includes(`${personaId}${path.sep}`))).toEqual([]);
          expect(open).not.toHaveBeenCalled();
        } finally {
          read.mockRestore();
          open.mockRestore();
        }
        expect((await sweepMemoryCandidates(candidate.expiresAt!)).expired).toBe(1);
      });
    });

    it('expires the notes of a Persona that works as well', async () => {
      await inFreshWorkspace(async (personaId) => {
        const otherId = await secondPersona();
        const busyNote = await storeMemoryCandidate(userCandidate(personaId));
        const otherNote = await storeMemoryCandidate(userCandidate(otherId));
        await routePersonaMailboxItem({
          personaId,
          idempotencyKey: 'work',
          kind: 'assignment',
          source: { kind: 'assignment', sourceId: 'work', idempotencyKey: 'work' },
          summary: 'work',
        });
        const claim = (await claimNextPersonaActivity({ personaId, ttlMs: 60_000 }))!;
        const later = otherNote.expiresAt! + 1;

        expect((await sweepMemoryCandidates(later)).expired).toBe(2);
        expect((await getPersonaMemory(personaId, busyNote.id)).status).toBe('forgotten');
        expect((await getPersonaMemory(otherId, otherNote.id)).status).toBe('forgotten');
        expect(claim.activity.personaId).toBe(personaId);
      });
    });

    it('never overwrites a note a person confirms while the upkeep waits for its turn', async () => {
      await inFreshWorkspace(async (personaId) => {
        const candidate = await storeMemoryCandidate(userCandidate(personaId));
        mockBeforeMutation = async () => {
          mockBeforeMutation = undefined;
          const now = Date.now();
          await saveMemoryItem({ ...candidate, status: 'active', reviewedAt: now, updatedAt: now + 1 });
        };

        expect((await sweepMemoryCandidates(candidate.expiresAt! + 1)).expired).toBe(0);

        expect(mockBeforeMutation).toBeUndefined();

        expect((await getPersonaMemory(personaId, candidate.id)).status).toBe('active');
      });
    });

    it('handles more notes than fit into one step and leaves only the one aside that cannot be saved', async () => {
      await inFreshWorkspace(async (personaId) => {
        const notes = Array.from({ length: 120 }, (_, index) => storedNote(personaId, `overdue-${index}`, { expiresAt: 2 }));
        await saveMemoryItems(personaId, notes);
        const broken = storedNote(personaId, 'overdue-broken', { expiresAt: 2, supersedes: ['gone'] });
        await saveIndexedCollectionItem(ENDURING_AGENT_COLLECTIONS.memoryItems, broken);

        expect((await sweepMemoryCandidates()).expired).toBe(120);
        expect((await listMemoryItems(personaId, { statuses: ['candidate'] })).map(note => note.id)).toEqual([broken.id]);

        await saveIndexedCollectionItem(ENDURING_AGENT_COLLECTIONS.memoryItems, storedNote(personaId, 'gone', { status: 'superseded' }));
        expect((await sweepMemoryCandidates()).expired).toBe(1);
      });
    });

    it('merges stored notes that say the same and keeps those that contradict each other', async () => {
      await inFreshWorkspace(async (personaId) => {
        const invoice = (days: number) => `Every invoice of this customer is archived after ${days} days in the shared folder.`;
        await saveMemoryItems(personaId, [
          storedNote(personaId, 'seven-a', { status: 'active', content: invoice(7) }),
          storedNote(personaId, 'seven-b', { status: 'active', content: invoice(7), createdAt: 2, updatedAt: 2 }),
          storedNote(personaId, 'eight', { status: 'active', content: invoice(8) }),
        ]);

        expect((await sweepMemoryCandidates()).merged).toBe(1);

        const active = await listMemoryItems(personaId, { statuses: ['active'] });
        expect(active.map(note => note.id).sort()).toEqual(['eight', 'seven-a']);
        expect((await sweepMemoryCandidates()).merged).toBe(0);
      });
    });

    it.each([
      ['stored as a contradiction', true],
      ['that only name other numbers', false],
    ])('never settles two confirmed notes %s through a third one that resembles both', async (_name, linked) => {
      await inFreshWorkspace(async (personaId) => {
        const invoice = (time: string) => `Every invoice of this customer is archived after ${time} days in the shared folder of the office.`;
        const confirmed = { status: 'active' as const, reviewedAt: 1 };
        const seven = storedNote(personaId, 'seven', { ...confirmed, content: invoice('7') });
        const eight = storedNote(personaId, 'eight', { ...confirmed, content: invoice('8') });
        const some = storedNote(personaId, 'some', { ...confirmed, content: invoice('some'), confidence: 1 });
        await saveMemoryItems(personaId, [seven, eight, some]);
        if (linked) {
          await saveMemoryItems(personaId, [{ ...seven, conflictsWith: ['eight'] }, { ...eight, conflictsWith: ['seven'] }]);
        }

        for (let pass = 0; pass < 3; pass += 1) expect((await sweepMemoryCandidates()).merged).toBe(0);

        const active = await listMemoryItems(personaId, { statuses: ['active'] });
        expect(active.map(note => note.id).sort()).toEqual(['eight', 'seven', 'some']);
        expect(active.find(note => note.id === 'seven')?.conflictsWith).toEqual(linked ? ['eight'] : undefined);
      });
    });

    it('merges a large group of equal notes in steps until one is left', async () => {
      await inFreshWorkspace(async (personaId) => {
        await saveMemoryItems(personaId, Array.from({ length: 120 }, (_, index) => storedNote(personaId, `equal-${index}`, {
          status: 'active',
          content: 'The release branch is stable.',
          sourceRefs: [{ kind: 'user_statement', id: 'source' }],
        })));

        expect((await sweepMemoryCandidates()).merged).toBe(117);
        expect((await sweepMemoryCandidates()).merged).toBe(2);
        expect((await sweepMemoryCandidates()).merged).toBe(0);
        expect(await listMemoryItems(personaId, { statuses: ['active'] })).toHaveLength(1);
      });
    });

    it('looks at everything again when its stored progress is damaged', async () => {
      await inFreshWorkspace(async (personaId) => {
        const candidate = await storeMemoryCandidate(userCandidate(personaId));
        let now = Date.now();
        for (const damaged of ['{', 'null', '{"version":1,"personas":{"x":null}}', `{"version":1,"personas":{"${personaId}":null}}`]) {
          await fs.writeFile(path.join(getWorkspaceDbDir(), 'persona-memory-upkeep.json'), damaged);
          await expect(sweepMemoryCandidates(now += 25 * 60 * 60 * 1000)).resolves.toMatchObject({ expired: 0 });
        }
        expect((await sweepMemoryCandidates(candidate.expiresAt!)).expired).toBe(1);
      });
    });

    it('tells the opposite of a note also when it is older than hundreds of others, and never another customer', async () => {
      await inFreshWorkspace(async (personaId) => {
        const phoneOf = (customer: string, number: number) => `Customer ${customer}'s phone number is ${number}.`;
        await saveMemoryItems(personaId, [
          storedNote(personaId, 'meyer', { status: 'active', content: phoneOf('Meyer', 5551234) }),
          ...Array.from({ length: 300 }, (_, place) => storedNote(personaId, `customer-${place}`, {
            status: 'active', content: phoneOf(`Number${place}`, 7000000 + place), updatedAt: 2 + place,
          })),
        ]);

        const changed = await storeMemoryCandidate(userCandidate(personaId, { content: phoneOf('Meyer', 5559876) }));

        expect(changed.conflictsWith).toEqual(['meyer']);
      });
    });

    it('ends a contradiction when one side is gone and completes a link stored on one side only', async () => {
      await inFreshWorkspace(async (personaId) => {
        await saveMemoryItems(personaId, [
          storedNote(personaId, 'kept', { status: 'active' }),
          storedNote(personaId, 'left', { status: 'active' }),
          storedNote(personaId, 'right', { status: 'active' }),
        ]);
        await saveMemoryItems(personaId, [
          storedNote(personaId, 'unconfirmed', { expiresAt: 2, conflictsWith: ['kept'] }),
          storedNote(personaId, 'kept', { status: 'active', conflictsWith: [] }),
          storedNote(personaId, 'left', { status: 'active', conflictsWith: ['right'] }),
        ]);
        await saveMemoryItem(storedNote(personaId, 'kept', { status: 'active', conflictsWith: ['unconfirmed'] }));

        await expect(sweepMemoryCandidates()).resolves.toEqual({ promoted: 0, expired: 1, repaired: 2, merged: 0 });

        expect((await getPersonaMemory(personaId, 'kept')).conflictsWith).toBeUndefined();
        expect(await getPersonaMemory(personaId, 'unconfirmed')).toMatchObject({ status: 'forgotten', conflictsWith: ['kept'] });
        expect((await getPersonaMemory(personaId, 'left')).conflictsWith).toEqual(['right']);
        expect((await getPersonaMemory(personaId, 'right')).conflictsWith).toEqual(['left']);
        await expect(sweepMemoryCandidates()).resolves.toEqual({ promoted: 0, expired: 0, repaired: 0, merged: 0 });
      });
    });
  });

  describe('auto-promotion', () => {
    const seenIn = (conversation: string, activity = conversation): Partial<CreateMemoryItemInput> => ({
      trust: 'model_inference',
      sourceRefs: [
        { kind: 'conversation', id: conversation, uri: `flujo://conversation/${conversation}` },
        { kind: 'activity', id: `upkeep-${activity}` },
      ],
    });

    async function seeInFourConversations(personaId: string, overrides: Partial<CreateMemoryItemInput> = {}) {
      let note = await storeMemoryCandidate(userCandidate(personaId, { ...seenIn('one'), ...overrides }));
      for (const conversation of ['two', 'three', 'four']) {
        note = await storeMemoryCandidate(userCandidate(personaId, { ...seenIn(conversation), ...overrides }));
      }
      return note;
    }

    it('is inert while the memory setting keeps auto-promotion off', async () => {
      // The memory setting is the only switch (#1449).
      await inFreshWorkspace(async (personaId) => {
        const note = await seeInFourConversations(personaId);
        const tomorrow = Date.now() + 2 * DAY_MS;

        expect((await sweepMemoryCandidates(tomorrow)).promoted).toBe(0);

        await setMemorySettings({ autoPromoteEnabled: true });
        expect((await sweepMemoryCandidates(tomorrow)).promoted).toBe(1);
        expect(await getPersonaMemory(personaId, note.id)).toMatchObject({
          status: 'active', lifecycleReason: 'auto_promoted',
        });
      });
    });

    it('keeps one waiting note per thing seen and starts its time anew', async () => {
      await inFreshWorkspace(async (personaId) => {
        const first = await storeMemoryCandidate(userCandidate(personaId, seenIn('one')));
        await saveMemoryItem({ ...first, expiresAt: first.expiresAt! - DAY_MS });
        const again = await storeMemoryCandidate(userCandidate(personaId, seenIn('two')));

        expect(again.id).toBe(first.id);
        expect(again.expiresAt).toBeGreaterThanOrEqual(first.expiresAt!);
        expect(await listMemoryItems(personaId)).toHaveLength(1);
      });
    });

    it('waits for the minimum age and counts a conversation once, however often it repeats the note', async () => {
      await inFreshWorkspace(async (personaId) => {
        await setMemorySettings({ autoPromoteEnabled: true });
        await storeMemoryCandidate(userCandidate(personaId, seenIn('one')));
        for (const activity of ['a', 'b', 'c', 'd']) {
          await storeMemoryCandidate(userCandidate(personaId, seenIn('one', activity)));
        }
        expect((await sweepMemoryCandidates(Date.now() + 2 * DAY_MS)).promoted).toBe(0);

        await seeInFourConversations(personaId);
        expect((await sweepMemoryCandidates()).promoted).toBe(0);
        expect((await sweepMemoryCandidates(Date.now() + 2 * DAY_MS)).promoted).toBe(1);
      });
    });

    it('never confirms text from outside', async () => {
      await inFreshWorkspace(async (personaId) => {
        await setMemorySettings({ autoPromoteEnabled: true });
        const note = await seeInFourConversations(personaId, { trust: 'external_untrusted' });
        expect(note.trust).toBe('external_untrusted');
        expect((await sweepMemoryCandidates(Date.now() + 2 * DAY_MS)).promoted).toBe(0);
      });
    });

    it('never confirms for a Persona that must not learn by itself, nor a correction', async () => {
      await inFreshWorkspace(async (personaId) => {
        await setMemorySettings({ autoPromoteEnabled: true });
        const original = await storeMemoryCandidate(userCandidate(personaId, { status: 'active', content: 'Deploy on Mondays.' }));
        const refs = ['one', 'two', 'three', 'four'].map(id => ({ kind: 'conversation' as const, id }));
        await storeMemoryCandidate(userCandidate(personaId, {
          content: 'Deploy on Tuesdays.', trust: 'model_inference', sourceRefs: refs, supersedes: [original.id],
        }));
        expect((await sweepMemoryCandidates(Date.now() + 2 * DAY_MS)).promoted).toBe(0);

        await seeInFourConversations(personaId);
        await updatePersona({ ...(await getPersona(personaId))!, autonomyLevel: 'locked', updatedAt: Date.now() + 1 });
        expect((await sweepMemoryCandidates(Date.now() + 2 * DAY_MS)).promoted).toBe(0);
      });
    });

    it('looks again as soon as a Persona may learn by itself', async () => {
      await inFreshWorkspace(async (personaId) => {
        await setMemorySettings({ autoPromoteEnabled: true });
        await seeInFourConversations(personaId);
        const mayLearn = async (autonomyLevel: 'locked' | 'learn_hints') => {
          const persona = (await getPersona(personaId))!;
          await updatePersona({ ...persona, autonomyLevel, updatedAt: persona.updatedAt + 1 });
        };
        const later = Date.now() + 2 * DAY_MS;

        await mayLearn('locked');
        expect((await sweepMemoryCandidates(later)).promoted).toBe(0);
        await mayLearn('learn_hints');
        expect((await sweepMemoryCandidates(later)).promoted).toBe(1);
      });
    });

    it('shows the contradiction when a waiting note is repeated after its opposite was confirmed', async () => {
      await inFreshWorkspace(async (personaId) => {
        await setMemorySettings({ autoPromoteEnabled: true });
        const backup = (state: string) => `The nightly backup of the customer database is ${state}.`;
        const waiting = await storeMemoryCandidate(userCandidate(personaId, { ...seenIn('zero'), content: backup('enabled') }));
        const opposite = await storeMemoryCandidate(userCandidate(personaId, { content: backup('disabled') }));
        await activateMemory(personaId, opposite.id);

        const repeated = await seeInFourConversations(personaId, { content: backup('enabled') });

        expect(repeated).toMatchObject({ id: waiting.id, status: 'candidate', conflictsWith: [opposite.id] });
        expect((await getPersonaMemory(personaId, opposite.id)).conflictsWith).toEqual([waiting.id]);
        expect(await listMemoryItems(personaId)).toHaveLength(2);
        expect((await sweepMemoryCandidates(Date.now() + 2 * DAY_MS)).promoted).toBe(0);

        await resolveMemoryConflict(personaId, waiting.id, {
          counterpartId: opposite.id, action: 'keep_both', reason: 'Two different databases.',
        });
        expect((await seeInFourConversations(personaId, { content: backup('enabled') })).conflictsWith).toBeUndefined();
        expect((await getPersonaMemory(personaId, opposite.id)).conflictsWith).toBeUndefined();
      });
    });

    it('keeps two waiting notes that differ in one name', async () => {
      await inFreshWorkspace(async (personaId) => {
        const say = (customer: string, conversation: string) => storeMemoryCandidate(userCandidate(personaId, {
          ...seenIn(conversation),
          content: `The customer ${customer} wants all invoices as PDF by mail to the office every Monday morning.`,
        }));
        const meyer = await say('Meyer', 'one');
        const huber = await say('Huber', 'two');

        expect(huber.id).not.toBe(meyer.id);
        expect((await say('Huber', 'three')).id).toBe(huber.id);
        expect((await getPersonaMemory(personaId, meyer.id)).sourceRefs).toEqual(meyer.sourceRefs);
        expect(await listMemoryItems(personaId)).toHaveLength(2);
      });
    });

    it('never takes two waiting notes that contradict each other for the same one', async () => {
      await inFreshWorkspace(async (personaId) => {
        const say = (days: number, conversation: string) => storeMemoryCandidate(userCandidate(personaId, {
          ...seenIn(conversation),
          content: `The customer wants every invoice to be archived after ${days} days in the shared folder.`,
        }));
        const seven = await say(7, 'one');
        const eight = await say(8, 'two');
        expect(eight.id).not.toBe(seven.id);
        expect((await say(7, 'three')).id).toBe(seven.id);
      });
    });
  });
});
