/**
 * Change history of shared items (#575, step 575-3): kept inside the
 * workspace, never cut, never refusing or failing a save, and the
 * "only my own saves since" rule behind the version check.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { MASKED_API_KEY } from '@/shared/types/constants';
import { runWithWorkspace } from '@/utils/workspace';
import {
  HISTORY_PACK_AT_ENTRIES, HISTORY_RECENT_ENTRIES, changedOnlyBy, getHistoryEntry, historyFilePath, listHistory, loadHistoryPage, recordHistory, renameHistory,
  type HistoryEntry,
} from '@/backend/services/sharedItems/history';
import { recentCount } from '@/utils/storage/packedPages';
import { historySnapshot, isSecretKey, restoreSecrets } from '@/backend/services/sharedItems/secrets';

const anna = { userId: 'u_anna000000000000000', name: 'Anna' };
const ben = { userId: 'u_ben0000000000000000', name: 'Ben' };

function entry(revision: string, previousRevision: string | null, actor = anna): HistoryEntry {
  return {
    v: 1, entryId: `1800000000000-${revision.padEnd(6, 'x')}`, at: 1_800_000_000_000, kind: 'flow', itemId: 'f1',
    action: previousRevision ? 'saved' : 'created', actor, revision, previousRevision, snapshot: null,
  };
}

describe('the "only my own saves since" rule', () => {
  const entries = [entry('f1', null), entry('f2', 'f1'), entry('f3', 'f2'), entry('f4', 'f3', ben), entry('f5', 'f4')];

  it('allows a save when every change since the base was the same person', () => {
    expect(changedOnlyBy(entries, 'f1', 'f3', anna.userId)).toBe(true);
    expect(changedOnlyBy(entries, 'f3', 'f3', anna.userId)).toBe(true);
  });

  it('refuses when someone else changed it in between, or a step was not recorded', () => {
    expect(changedOnlyBy(entries, 'f1', 'f5', anna.userId)).toBe(false);
    expect(changedOnlyBy(entries, 'f4', 'f5', ben.userId)).toBe(false);
    expect(changedOnlyBy(entries, 'f1', 'f9', anna.userId)).toBe(false);
    expect(changedOnlyBy([entry('f3', 'f2')], 'f1', 'f3', anna.userId)).toBe(false);
  });

  it('stops on a loop instead of spinning', () => {
    expect(changedOnlyBy([entry('a', 'b'), entry('b', 'a')], 'z', 'a', anna.userId)).toBe(false);
  });
});

describe('history files', () => {
  let dir: string;
  const previous = process.env.FLUJO_DATA_DIR;
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-history-'));
    process.env.FLUJO_DATA_DIR = dir;
  });
  afterEach(async () => {
    if (previous === undefined) delete process.env.FLUJO_DATA_DIR;
    else process.env.FLUJO_DATA_DIR = previous;
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5 });
  });

  const inWorkspace = <T>(task: () => Promise<T>) => runWithWorkspace('sales-ws', task);

  it('keeps each item\'s history inside its own workspace', async () => {
    await inWorkspace(() => recordHistory({
      kind: 'model', itemId: 'm1', action: 'saved', actor: anna, revision: 'h2', previousRevision: 'h1', snapshot: { name: 'gpt' },
    }));
    const file = historyFilePath('model', 'm1', 'sales-ws');
    expect(file.startsWith(path.join(dir, 'workspaces', 'sales-ws', 'db', 'history', 'model'))).toBe(true);
    const entries = await inWorkspace(() => listHistory('model', 'm1'));
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ action: 'saved', actor: anna, revision: 'h2', previousRevision: 'h1' });
    expect(await runWithWorkspace('other-ws', () => listHistory('model', 'm1'))).toEqual([]);
  });

  it('keeps every version, packs the older ones and never refuses a write', async () => {
    await inWorkspace(async () => {
      const save = (index: number) => recordHistory({
        kind: 'flow', itemId: 'busy', action: 'saved', actor: anna,
        revision: `f${index + 1}`, previousRevision: `f${index}`, snapshot: { padding: 'x'.repeat(40) },
      });
      const first = (await save(0))!;
      const earlier = Array.from({ length: HISTORY_PACK_AT_ENTRIES - 2 }, (_, index) => ({
        ...first, entryId: `${first.entryId}-${index}`, revision: `f${index + 2}`, previousRevision: `f${index + 1}`,
      }));
      await fs.appendFile(historyFilePath('flow', 'busy', 'sales-ws'), earlier.map(item => `${JSON.stringify(item)}\n`).join(''));
      for (let index = HISTORY_PACK_AT_ENTRIES - 1; index <= HISTORY_PACK_AT_ENTRIES; index++) expect(await save(index)).not.toBeNull();
    });
    const entries = await inWorkspace(() => listHistory('flow', 'busy'));
    expect(entries).toHaveLength(HISTORY_RECENT_ENTRIES);
    expect(entries.at(-1)?.revision).toBe(`f${HISTORY_PACK_AT_ENTRIES + 1}`);
    const newest = await inWorkspace(() => loadHistoryPage('flow', 'busy'));
    const older = await inWorkspace(() => loadHistoryPage('flow', 'busy', newest.older!));
    expect([...older.entries, ...newest.entries].map(item => item.revision))
      .toEqual(Array.from({ length: HISTORY_PACK_AT_ENTRIES + 1 }, (_, index) => `f${index + 1}`));
    expect(older.older).toBeNull();
    expect(await inWorkspace(() => getHistoryEntry('flow', 'busy', older.entries[0].entryId))).toEqual(older.entries[0]);
  });

  it('keeps one entry for a change a person goes on with, with the version before all of it', async () => {
    const save = (index: number, padding: number, goesOn = true, actor = anna) => recordHistory({
      kind: 'flow', itemId: 'typing', action: 'saved', actor, revision: `f${index + 1}`, previousRevision: `f${index}`, snapshot: 'ü'.repeat(padding), goesOn,
    });
    await inWorkspace(async () => {
      await save(0, 5, false);
      await save(1, 5, false);
      await save(2, 900);
      await save(3, 3);
      await save(4, 3, true, ben);
    });
    const entries = await inWorkspace(() => listHistory('flow', 'typing'));
    expect(entries.map(({ revision, previousRevision, snapshot }) => [revision, previousRevision, snapshot])).toEqual([['f1', 'f0', 'üüüüü'], ['f4', 'f1', 'üüü'], ['f5', 'f4', 'üüü']]);
    expect((await fs.readFile(historyFilePath('flow', 'typing', 'sales-ws'), 'utf8')).split('\n')).toHaveLength(4);
  });

  it('goes on under a new name, with what is recorded there already', async () => {
    const save = (itemId: string, revision: string, actor = anna) => inWorkspace(() => recordHistory({
      kind: 'mcp-server', itemId, action: 'saved', actor, revision, previousRevision: null, snapshot: null,
    }));
    const recordedAs = async (itemId: string) => {
      const found: string[] = [];
      for (let before: number | undefined | null; before !== null;) {
        const page = await inWorkspace(() => loadHistoryPage('mcp-server', itemId, before ?? undefined));
        found.unshift(...page.entries.map(({ revision }) => revision!));
        before = page.older;
      }
      return found;
    };
    await save('one', 'a');
    await save('two', 'b', ben);
    await Promise.all([inWorkspace(() => renameHistory('mcp-server', 'one', 'two')), save('two', 'c', ben)]);
    expect(await recordedAs('two')).toEqual(['a', 'b', 'c']);
    expect(await recordedAs('one')).toEqual([]);

    const many = async (itemId: string, prefix: string) => {
      const first = (await save(itemId, `${prefix}0`))!;
      const more = Array.from({ length: HISTORY_PACK_AT_ENTRIES }, (_, index) => ({ ...first, entryId: `${first.entryId.slice(0, 14)}${prefix}-${String(index).padStart(6, '0')}`, revision: `${prefix}${index + 1}` }));
      await fs.appendFile(historyFilePath('mcp-server', itemId, 'sales-ws'), more.map(item => `${JSON.stringify(item)}\n`).join(''));
      await save(itemId, `${prefix}last`);
      return [`${prefix}0`, ...more.map(({ revision }) => revision), `${prefix}last`];
    };
    const [older, newer] = [await many('old', 'o'), await many('new', 'n')];
    await inWorkspace(() => renameHistory('mcp-server', 'old', 'new'));
    expect(await recordedAs('new')).toEqual([...older, ...newer]);
    expect(await recordedAs('old')).toEqual([]);
  });

  it('packs large versions earlier', () => {
    const big = Array.from({ length: 5 }, (_, index) => ({ ...entry(`f${index}`, null), snapshot: 'y'.repeat(1000) }));
    expect(recentCount(big, 200, 2500)).toBe(2);
    expect(recentCount(big, 200, 10)).toBe(1);
  });

  it('skips a line cut short by a crash and keeps the rest readable', async () => {
    await inWorkspace(() => recordHistory({ kind: 'flow', itemId: 'torn', action: 'created', actor: anna, revision: 'f1', previousRevision: null, snapshot: null }));
    await fs.appendFile(historyFilePath('flow', 'torn', 'sales-ws'), '{"v":1,"entryId":"18000');
    await inWorkspace(() => recordHistory({ kind: 'flow', itemId: 'torn', action: 'saved', actor: ben, revision: 'f2', previousRevision: 'f1', snapshot: null }));
    const entries = await inWorkspace(() => listHistory('flow', 'torn'));
    expect(entries.map(item => item.revision)).toEqual(['f1', 'f2']);
  });

  it('never throws when the history cannot be written; the save goes on', async () => {
    await fs.mkdir(path.join(dir, 'workspaces', 'sales-ws', 'db'), { recursive: true });
    await fs.writeFile(path.join(dir, 'workspaces', 'sales-ws', 'db', 'history'), 'not a folder');
    await expect(inWorkspace(() => recordHistory({
      kind: 'flow', itemId: 'f1', action: 'saved', actor: anna, revision: 'f2', previousRevision: 'f1', snapshot: null,
    }))).resolves.toBeNull();
  });
});

describe('secrets never reach the history', () => {
  it('masks model keys and MCP secrets but keeps settings and global references', () => {
    expect(historySnapshot('model', { id: 'm1', ApiKey: 'encrypted:abc', maxTokens: 100, temperature: '0.2' }))
      .toEqual({ id: 'm1', ApiKey: MASKED_API_KEY, maxTokens: 100, temperature: '0.2' });
    expect(historySnapshot('model', { id: 'm1', ApiKey: '${global:OPENAI_KEY}' })).toEqual({ id: 'm1', ApiKey: '${global:OPENAI_KEY}' });
    const server = historySnapshot('mcp-server', {
      name: 'github', command: 'npx', env: { GITHUB_TOKEN: { value: 'encrypted:x', metadata: { isSecret: true } }, MODE: 'fast' },
      headers: { Authorization: 'Bearer abc' }, oauthTokens: { access_token: 'secret' }, oauthClientSecret: 'shh',
    });
    expect(server).toEqual({
      name: 'github', command: 'npx', env: { GITHUB_TOKEN: { value: MASKED_API_KEY, metadata: { isSecret: true } }, MODE: 'fast' },
      headers: { Authorization: MASKED_API_KEY }, oauthClientSecret: MASKED_API_KEY,
    });
    expect(JSON.stringify(server)).not.toMatch(/encrypted:|abc|shh|access_token/);
  });

  it('masks secret-looking settings anywhere in a flow, not token counts', () => {
    const flow = historySnapshot('flow', {
      id: 'f1', nodes: [{ data: { properties: { apiKey: 'sk-live', password: 'p', maxTokens: 50, note: 'encrypted:zz' } } }],
    }) as { nodes: Array<{ data: { properties: Record<string, unknown> } }> };
    expect(flow.nodes[0].data.properties).toEqual({ apiKey: MASKED_API_KEY, password: MASKED_API_KEY, maxTokens: 50, note: MASKED_API_KEY });
    expect(['maxTokens', 'contextTokens', 'promptTemplate'].some(isSecretKey)).toBe(false);
    expect(['ApiKey', 'clientSecret', 'oauthTokens', 'Authorization', 'access_token', 'token'].every(isSecretKey)).toBe(true);
  });

  it('puts today\'s secret back when an older version is restored', () => {
    expect(restoreSecrets({ ApiKey: MASKED_API_KEY, temperature: '0.1' }, { ApiKey: MASKED_API_KEY, temperature: '0.9' }))
      .toEqual({ ApiKey: MASKED_API_KEY, temperature: '0.1' });
    expect(restoreSecrets({ env: { KEY: { value: MASKED_API_KEY } } }, { env: { KEY: { value: 'encrypted:now' } } }))
      .toEqual({ env: { KEY: { value: 'encrypted:now' } } });
  });
});
