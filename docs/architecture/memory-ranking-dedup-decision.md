# Memory ranking and notes that say the same

Status: **Accepted**; the rule for notes that say the same was changed on 2026-12-24 (issue [#2032](https://github.com/mario-andreschak/FLUJO/issues/2032))

Approval date: **2026-08-21**

Decision owner: issue [#467](https://github.com/mario-andreschak/FLUJO/issues/467), following the implementation from issue [#450](https://github.com/mario-andreschak/FLUJO/issues/450).

## Decision

The production memory kernel retains these code-level defaults:

- A new note that says the same as a confirmed one is **added to it in place**. The existing item keeps its stable ID, receives normalized and deduplicated provenance, and increments confidence and importance within their caps.
- Two notes say the same only when they have **the same words in the same order**, the same kind and scope, and hold for the same time (`memoryStatementKey` in `memoryDeduplication.ts`). Every confirmed note is compared, however many there are. In doubt the new note is stored as its own and waits for review.
- `MEMORY_RANKING_WEIGHTS.recencyHalfLifeDays` remains **90 days**. Non-core memory recency decays exponentially and respects the configured floor; core memories remain exempt.
- `MEMORY_DEDUP_SETTINGS.maxSourceRefsPerItem` remains **64**.

The defaults live in `src/backend/services/enduringAgents/memoryRanking.ts`. Experiments fork the complete settings explicitly; they do not create persisted workspace settings.

## What counts as the same words

These differences are typing and do not matter: spaces and line breaks (also around Chinese characters and before `%`, `:`, `;`, `!`, `?`), the kind of quotation mark (also `« … »` with the French spaces inside, and `「…」`), apostrophe or dash, full-width letters and digits, the two ways to store an accented letter, one full stop at the end, and a capital letter at the very beginning.

Everything else matters, because in some language it changes what is said: `Müller` and `Muller`, `Maßen` and `Massen`, German `Sie` and `sie`, `us` and `US`, `10²` and `102`, `-5` and `5`, `C++` and `C#`, and the comma in "No, quiere facturas" and "No quiere facturas".

There is no list of words for any language and no call to an AI. A note in other words waits for review, also when a person would see that it says the same: "10 kg" and "10kg" are such a pair, because the same space makes "3 A machines" out of "3A machines".

## Measured

`__tests__/fixtures/memory-ranking/note-pairs-v1.json` holds 245 invented pairs, 35 for each of the seven languages of FLUJO. The table says how many the rule joined.

| How the new note relates to the confirmed one | Pairs | Should join | Before: 82 % of the letters alike | Now: same words |
|---|---|---|---|---|
| The same, typed differently | 42 | yes | 39 | 42 |
| The same in other words | 28 | may wait | 11 | 0 |
| Another person, place or thing | 42 | no | 37 | 0 |
| Another number, date, amount or unit | 42 | no | 42 | 0 |
| The opposite | 35 | no | 27 | 0 |
| More precise | 28 | no | 26 | 0 |
| Outdated | 28 | no | 22 | 0 |

So 154 of 175 pairs that must stay apart were joined, now none. The search for contradictions ran before the old rule and caught 21 of them; 133 were still lost, among them all names, because it knows English words only.

The price is 11 pairs in other words that are no longer joined. Each costs one more note in the review list. A joined one costs a fact that is stored nowhere.

```sh
npm run test:memory-experiment -- --fixture=__tests__/fixtures/memory-ranking/note-pairs-v1.json
```

The old numbers come from the same command on the commit that added the pairs, before the rule changed.

## Rationale

Adding to the existing memory preserves stable IDs, prevents generic sibling proliferation, and combines provenance without weakening the activation policy. The search is restricted to active memories owned by the same Persona with the same kind and scope, and takes the newest, then the first ID.

When no active memory matches, an incoming candidate is added to a waiting candidate of the same trust by the same rule: one waiting note gains a source and its time to expire starts anew. The number of different conversations among its sources is what the memory upkeep counts before it confirms a note by itself.

The memory upkeep merges stored active memories by the same rule. These notes were confirmed and the app cannot bring a retired one back.

The agent that proposed the note is told what happened to it: saved as a new note that waits for review, or not saved because a confirmed or waiting note already says exactly this (`describeProposedMemory`). The result of a memory upkeep run counts the already known notes apart from the new ones.

Explicit `supersedes` and `conflictsWith` relationships represent corrections or known disagreement, not repetition. Those writes, and internal writes using `skipNearDuplicateMerge`, bypass the rule so the intentional relationship remains visible. A contradiction that FLUJO finds by itself does not: a repeated note is added to the one that says the same, and the contradiction is stored on both sides of that one, unless the user already settled it.

Notes that the old rule swallowed were never stored. They cannot be brought back.

A 90-day half-life balances freshness with continuity.

## Alternatives considered

- **Implicit supersession for every similar note:** rejected because it changes record IDs, retrieval multiplicity, provenance, and compatibility expectations without evidence that the incoming wording is a correction.
- **A threshold for similarity, higher or lower:** rejected. In a long sentence one other name changes fewer letters than another way to say the same, so no number separates the two groups.
- **Lists of names, negations, units or opposites:** rejected because they are needed for every language and never complete.
- **An AI or embeddings for every note:** rejected because of cost and because two customers are neighbours for embeddings too.
- **A search of notes by meaning:** it was built for issue #451 and taken out again, because nothing ever made the numbers it compared and it needed one more AI, with a key of its own, that reads every note. Forms of words, the most important other notes behind those that fit, and the agent's own AI, which can ask again in other words, take its place.
- **Runtime or workspace settings:** deferred because validation, persistence, API/UI exposure, versioning, and compatibility behavior need a separate design.

## Safety and compatibility

This decision changes no public API shape and requires no migration. Reinforcement retains the survivor's ownership, lifecycle, and stable ID. Confidence and importance remain capped at 1, source references are normalized, deduplicated, and capped, and a trust upgrade is accepted only when the active-memory activation policy permits the incoming trust and provenance.

Ranking changes can reorder recall results even when storage is unchanged. Any future tuning must therefore update the constants, decision record, exact-value tests, boundary tests, and ranking regression fixtures together.

## Rollback and tuning

`MEMORY_DEDUP_SETTINGS.enabled = false` is the rollback switch for adding a new note to a stored one. It is a **code-level kill switch**, not a runtime operator control; changing it requires a build and deployment. Disabling it saves every note as its own and does not split memories already reinforced.

Before changing the merge strategy, the 90-day half-life or what counts as the same words, require:

1. labeled samples or privacy-safe aggregate evidence, for example more pairs in `note-pairs-v1.json` (`__tests__/memory/notePairs.test.ts` checks them);
2. explicit precision, recall, and ranking success criteria;
3. deterministic persistence and ranking regression tests; and
4. a compatibility review for IDs, provenance, retrieval, and existing callers.

Network telemetry and dashboards are outside this decision. Memory content, source references, memory IDs, workspace IDs, tenant identifiers, and record-linked similarity samples must never be emitted. Any observability follow-up requires a separately approved aggregate-only, retention-bounded design.
