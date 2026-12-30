import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { writeRunResource, getRunResourceLocalPath, _setRunResourcesDirForTests, _clearRunResourceSettingsCache } from '@/backend/services/runResources';
import { executeRunResourceTool } from '@/backend/execution/flow/handlers/runResourceTools';
import type { RunResourceEntry } from '@/shared/types/runResources';

jest.mock('@/utils/storage/backend', () => ({
  ...jest.requireActual('@/utils/storage/backend'), loadItem: jest.fn(async (_key, defaults) => defaults),
}));

let directory: string;
let previous: string;

const storeResult = async (text: string, conversationId = 'stored-search'): Promise<RunResourceEntry> => {
  const written = await writeRunResource({
    conversationId, mimeType: 'text/plain', kind: 'text', data: { text },
    producedBy: { source: 'tool-result', toolCallId: 'call-' + Math.random().toString(36).slice(2) },
  });
  if ('skipped' in written) throw new Error('Fixture could not be stored');
  return written;
};

const bigResult = () => Array.from({ length: 3000 }, (_, line) => (
  line === 1234 ? 'export function needleTarget() { return 42; }' : `const filler${line} = ${line};`
)).join('\n');

beforeAll(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-stored-search-'));
  previous = _setRunResourcesDirForTests(directory);
  _clearRunResourceSettingsCache();
});

afterAll(async () => {
  _setRunResourcesDirForTests(previous);
  _clearRunResourceSettingsCache();
  await fs.rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe('search_text inside a stored tool result', () => {
  it('finds a literal with its line number and a range the model can read back', async () => {
    const text = bigResult();
    const entry = await storeResult(text);
    const outcome = await executeRunResourceTool('read_resource',
      { uri: entry.uri, search_text: 'needleTarget' }, { conversationId: 'stored-search' });
    expect(outcome.success).toBe(true);
    const data = outcome.data as { matches: Array<{ line: number; start_char: number; end_char: number; text: string }>; complete: boolean; totalChars: number };
    expect(data.complete).toBe(true);
    expect(data.totalChars).toBe(text.length);
    expect(data.matches).toHaveLength(1);
    expect(data.matches[0].line).toBe(1235);
    expect(data.matches[0].text).toContain('export function needleTarget() { return 42; }');
    expect(text.slice(data.matches[0].start_char, data.matches[0].end_char)).toBe(data.matches[0].text);
  });

  it('pages through many matches without repeating or dropping one', async () => {
    const entry = await storeResult(Array.from({ length: 200 }, (_, line) => `row ${line}: marker`).join('\n'));
    const rows: number[] = [];
    let startChar = 0;
    for (let page = 0; page < 50; page += 1) {
      const outcome = await executeRunResourceTool('read_resource',
        { uri: entry.uri, search_text: 'marker', start_char: startChar, max_chars: 600 }, { conversationId: 'stored-search' });
      const data = outcome.data as { matches: Array<{ line: number }>; complete: boolean; next_start_char?: number };
      rows.push(...data.matches.map(match => match.line));
      if (data.complete) break;
      expect(data.next_start_char).toBeGreaterThan(startChar);
      startChar = data.next_start_char!;
    }
    expect(rows.length).toBe(new Set(rows).size);
    expect(rows[0]).toBe(1);
    expect(rows.length).toBeGreaterThan(20);
  });

  it('finds passages anywhere in a text of any size, also where two pieces of the file meet', async () => {
    const lines = Array.from({ length: 900_000 }, (_, line) => `entry ${line}: größer`);
    const text = lines.join('\n');
    const written = await writeRunResource({
      conversationId: 'stored-search', mimeType: 'text/plain', kind: 'text', data: { text }, producedBy: { source: 'user-input' },
    });
    if ('skipped' in written) throw new Error('Fixture could not be stored');
    expect(written.size).toBeGreaterThan(16 * 1024 * 1024);
    for (const line of [0, 48_769, 390_000, 899_999]) {
      const outcome = await executeRunResourceTool('read_resource',
        { uri: written.uri, search_text: `entry ${line}: ` }, { conversationId: 'stored-search' });
      const data = outcome.data as { matches: Array<{ line: number; start_char: number; end_char: number; text: string }>; totalChars: number };
      expect(data.matches.map(match => match.line)).toEqual([line + 1]);
      expect(text.slice(data.matches[0].start_char, data.matches[0].end_char)).toBe(data.matches[0].text);
      expect(data.totalChars).toBe(text.length);
    }
  });

  it('returns no match for text that is not there', async () => {
    const entry = await storeResult('nothing to see');
    const outcome = await executeRunResourceTool('read_resource',
      { uri: entry.uri, search_text: 'absent' }, { conversationId: 'stored-search' });
    expect(outcome.data).toMatchObject({ matches: [], complete: true });
  });

  it('refuses a stored text that changed after it was saved', async () => {
    const entry = await storeResult('original text with a needle');
    await fs.writeFile((await getRunResourceLocalPath(entry.uri))!, 'tampered text with a needle');
    const outcome = await executeRunResourceTool('read_resource',
      { uri: entry.uri, search_text: 'needle' }, { conversationId: 'stored-search' });
    expect(outcome.success).toBe(false);
  });

  it('does not search a result of another conversation', async () => {
    const entry = await storeResult('foreign needle', 'someone-else');
    const outcome = await executeRunResourceTool('read_resource',
      { uri: entry.uri, search_text: 'needle' }, { conversationId: 'stored-search' });
    expect(outcome.success).toBe(false);
  });
});
