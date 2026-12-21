import { modelTextOfToolResult, toolResultModelText } from '@/shared/toolResultModelText';

const saved = (result: Record<string, unknown>) => JSON.stringify(result);
const backslashes = (text: string) => (text.match(/\\/g) ?? []).length;

describe('toolResultModelText (#1863)', () => {
  it('gives the model the text of a saved result, escaped once instead of twice', () => {
    const payload = { path: 'C:\\Users\\Moe\\notes.json', content: '{"a": "b\\\\c"}\n' };
    const text = JSON.stringify(payload, null, 2);
    const stored = saved({ content: [{ type: 'text', text }], structuredContent: payload });

    expect(toolResultModelText(stored)).toBe(text);
    expect(backslashes(toolResultModelText(stored)) * 2).toBeLessThan(backslashes(stored));
  });

  it('drops structuredContent only when a text block already says the same', () => {
    const payload = { name: 'ä', count: 2 };
    const pythonStyle = '{"name": "\\u00e4", "count": 2}';
    expect(toolResultModelText(saved({ content: [{ type: 'text', text: pythonStyle }], structuredContent: payload })))
      .toBe(pythonStyle);
    expect(toolResultModelText(saved({ content: [{ type: 'text', text: 'Found 2 items.' }], structuredContent: payload })))
      .toBe('Found 2 items.\n{"name":"ä","count":2}');
  });

  it('keeps every block, drops _meta and marks errors', () => {
    const stored = saved({
      isError: true,
      content: [
        { type: 'text', text: 'not found' },
        { type: 'resource_link', uri: 'flujo://run/c/r', name: 'shot.png' },
      ],
      _meta: { 'io.flujo/host-owner-scope': 'run:1' },
    });
    expect(toolResultModelText(stored))
      .toBe('Error: not found\n{"type":"resource_link","uri":"flujo://run/c/r","name":"shot.png"}');
    expect(toolResultModelText(saved({ isError: true, content: [{ type: 'text', text: 'Error: boom' }] })))
      .toBe('Error: boom');
  });

  it('leaves text that is not a saved tool result unchanged', () => {
    for (const text of [
      'plain words',
      'Error: Tool call failed on web.',
      '{"content":"a string"}',
      '{"content":[]}',
      '{"content":[{"text":"no type"}]}',
      '{"content":[ broken',
      '"a quoted string"',
    ]) {
      expect(toolResultModelText(text)).toBe(text);
    }
  });

  it('reads a CallToolResult object directly', () => {
    expect(modelTextOfToolResult({ content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }] })).toBe('a\nb');
    expect(modelTextOfToolResult('text')).toBeUndefined();
    expect(modelTextOfToolResult({ data: 1 })).toBeUndefined();
  });
});
