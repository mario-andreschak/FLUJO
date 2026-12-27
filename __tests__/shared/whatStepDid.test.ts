import { whatStepDid, type StepPart } from '@/shared/utils/whatStepDid';

const did = (toolName: string, args: unknown, result?: unknown, rest = {}) => whatStepDid({
  toolName,
  arguments: typeof args === 'string' ? args : JSON.stringify(args),
  result: result === undefined || typeof result === 'string' ? result : JSON.stringify(result),
  ...rest,
});

/** An answer the way the apps of FLUJO wrap it. */
const wrapped = (value: unknown) => ({
  content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }],
  _meta: { 'io.flujo/host-owner-scope': 'x' },
});

const signs = { added: '+', removed: '-', same: ' ', gap: '…' };
/** The parts as somebody sees them. */
const seen = (parts: StepPart[]) => parts.map(part => {
  if (part.kind === 'fields') return part.fields.map(({ name, text }) => `${name}: ${text}`).join('\n');
  const text = part.kind === 'lines' ? part.lines.map(line => signs[line.kind] + line.text).join('\n') : part.text;
  return part.name ? `[${part.name}]\n${text}` : text;
});

describe('a command', () => {
  const output = 'Charlie 1\nCharlie "2"\n';
  it.each<[string, string, unknown, unknown]>([
    ['the app bash', 'bash__run', { command: 'npm test' }, wrapped({ exitCode: 0, cwd: '/x', shell: 'bash', output, truncated: false })],
    ['Claude', 'Bash', { command: 'npm test', description: 'Run the tests' }, output],
    ['Claude, in blocks', 'Bash', { command: 'npm test' }, [{ type: 'text', text: output }]],
    ['Claude, in two parts', 'Bash', { command: 'npm test' }, { stdout: output, stderr: '', interrupted: false }],
    ['Codex', 'shell', { command: ['bash', '-lc', 'npm test'] }, { output, metadata: { exit_code: 0 } }],
    ['Antigravity', 'run_command', { CommandLine: 'npm test', Cwd: '/x' }, output],
    ['Antigravity, through its own tool', 'call_mcp_tool', { ServerName: 'bash', ToolName: 'run', Arguments: { command: 'npm test' } },
      wrapped({ exitCode: 0, output })],
  ])('of %s stands with its output, line by line', (_who, tool, args, result) => {
    expect(seen(did(tool, args, result))).toEqual(['npm test', output]);
  });

  it('that writes data keeps it as it wrote it', () => {
    expect(seen(did('Bash', { command: 'cat a.json' }, '{"message":"hi"}')).at(-1)).toBe('{"message":"hi"}');
  });

  it('that writes data with a field called error keeps all of it', () => {
    const text = '{"error":"not_found","code":404,"hint":"use /v2"}';
    expect(seen(did('Bash', { command: 'curl a.example' }, text)).at(-1)).toBe(text);
    expect(seen(did('bash__run', { command: 'curl a.example' }, wrapped({ exitCode: 0, output: text }))).at(-1)).toBe(text);
  });

  it('that failed without a word says with which number', () => {
    expect(did('bash__run', { command: 'false' }, wrapped({ exitCode: 1, output: '' })).at(-1)).toEqual({ kind: 'text', text: '', code: 1 });
    expect(did('shell', { command: 'false' }, { output: '', metadata: { exit_code: 2 } }).at(-1)).toEqual({ kind: 'text', text: '', code: 2 });
  });

  it('that goes on has no output yet', () => {
    expect(seen(did('bash__run', { command: 'npm test' }))).toEqual(['npm test']);
  });

  it('that could not start says why', () => {
    expect(seen(did('bash__run', { command: 'x' }, wrapped({ error: 'Command failed to start', cwd: '/x' }), { failed: true })))
      .toEqual(['x', 'Command failed to start']);
  });
});

describe('a change', () => {
  const change = [' const a = 1;\n-const b = 2;\n+const b = 3;'];
  const [before, after] = ['const a = 1;\nconst b = 2;', 'const a = 1;\nconst b = 3;'];
  it.each<[string, string, unknown]>([
    ['the app files', 'filesystem__edit_file', { path: 'a.ts', edits: [{ oldText: before, newText: after }] }],
    ['Claude', 'Edit', { file_path: 'a.ts', old_string: before, new_string: after }],
    ['Claude, several at once', 'MultiEdit', { file_path: 'a.ts', edits: [{ old_string: before, new_string: after }] }],
    ['Antigravity', 'replace_file_content', { TargetFile: 'a.ts', TargetContent: before, ReplacementContent: after }],
    ['Antigravity, several at once', 'multi_replace_file_content',
      { TargetFile: 'a.ts', ReplacementChunks: [{ TargetContent: before, ReplacementContent: after }] }],
  ])('by %s shows the lines that came and went', (_who, tool, args) => {
    expect(seen(did(tool, args, 'The file was updated.'))).toEqual(change);
  });

  it('as a patch of Codex stands under the name of each file', () => {
    const input = '*** Begin Patch\n*** Update File: a.ts\n@@\n const a = 1;\n-const b = 2;\n+const b = 3;\n*** Add File: b.ts\n+new\n*** End Patch\n';
    const expected = [`[a.ts]\n${change[0]}`, '[b.ts]\n+new'];
    expect(seen(did('apply_patch', { input }))).toEqual(expected);
    expect(seen(did('apply_patch', input))).toEqual(expected);
  });

  it('as a patch of git keeps a removed line that begins with two dashes', () => {
    const diff = '--- a/q.sql\n+++ b/q.sql\n@@ -1,2 +1,1 @@\n select 1;\n--- old\n@@ -9 +8 @@\n+-- new\n';
    expect(seen(did('filesystem__edit_file', { path: 'q.sql', diff }))).toEqual(['[q.sql]\n select 1;\n--- old\n…\n+-- new']);
  });

  it('that did not work also says why', () => {
    const parts = did('filesystem__edit_file', { path: 'a.ts', edits: [{ oldText: 'x', newText: 'y' }] }, wrapped({ error: 'oldText was not found' }), { failed: true });
    expect(seen(parts)).toEqual(['-x\n+y', 'oldText was not found']);
  });

  it('of a whole file shows its text', () => {
    expect(seen(did('Write', { file_path: 'a.json', content: '{"a":1}' }, 'File created'))).toEqual(['{"a":1}']);
  });
});

describe('what was read or found', () => {
  it('is the text of the file', () => {
    expect(seen(did('filesystem__read_file', { path: 'a' }, wrapped({ path: '/a', from: 1, to: 2, content: 'one\ntwo', contentHash: 'ab' })))).toEqual(['one\ntwo']);
    expect(seen(did('Read', { file_path: 'a' }, '1\tone\n2\ttwo'))).toEqual(['1\tone\n2\ttwo']);
  });

  it('is the text of each file, or why there is none', () => {
    const files = [{ path: '/a', content: 'one' }, { requestedPath: 'b', error: 'File not found' }];
    expect(seen(did('filesystem__read_file', { paths: ['a', 'b'] }, wrapped({ files })))).toEqual(['[/a]\none', '[b]\nFile not found']);
  });

  it.each([
    ['package.json', { name: 'tea', files: ['dist', 'README.md'] }],
    ['tsconfig.json', { compilerOptions: { strict: true }, files: [] }],
    ['a page', { title: 'Tea', content: 'Hello', draft: false }],
    ['a list', [1, { a: null, _id: 7 }]],
  ])('is the whole text of %s, whatever stands in it', (_what, file) => {
    const text = JSON.stringify(file, null, 2);
    const parts = [{ kind: 'text', text }];
    expect(did('filesystem__read_text_file', { path: 'a.json' }, wrapped(text))).toEqual(parts);
    expect(did('Read', { file_path: 'a.json' }, text)).toEqual(parts);
    expect(did('filesystem__read_file', { path: 'a.json' }, wrapped({ path: '/a.json', content: text }))).toEqual(parts);
  });

  it('is what is known of a picture that was read beside a text', () => {
    const files = [{ path: '/a', content: 'one' }, { path: '/b.png', mimeType: 'image/png' }];
    expect(seen(did('filesystem__read_file', { paths: ['a', 'b.png'] }, wrapped({ files })))).toEqual(['[/a]\none', '[/b.png]\nmime type: image/png']);
  });

  it('is only the reason when it could not be read', () => {
    expect(seen(did('filesystem__read_file', { path: 'a' }, wrapped({ error: 'File not found' }), { failed: true }))).toEqual(['File not found']);
  });

  it('is a name in a line where a search has only names', () => {
    expect(seen(did('filesystem__search', { path: '.' }, wrapped({ files: ['a.ts', 'b.ts'], count: 2 })))).toEqual(['a.ts\nb.ts']);
    expect(seen(did('filesystem__list_directory', { path: '.' }, wrapped({ entries: ['a.ts', 'b.ts'] })))).toEqual(['a.ts\nb.ts']);
  });

  it('is one place in a line', () => {
    expect(seen(did('filesystem__search', { path: '.', contentPattern: 'tea' }, wrapped({ matches: [{ path: 'a.md', line: 3, text: 'tea' }, { path: 'tea.md' }], hasMore: false }))))
      .toEqual(['a.md: 3: tea\ntea.md']);
    expect(seen(did('filesystem__dir_tree', { path: '.' }, wrapped({ path: '/x', tree: [{ name: 'src', type: 'directory', children: [{ name: 'a.ts', type: 'file' }] }] }))))
      .toEqual(['src/\n  a.ts']);
  });
});

describe('an app nobody knows', () => {
  it('shows everything with its name, and no program text', () => {
    expect(seen(did('shop__order', { itemId: 7, options: { giftWrap: true, note: 'a\nb' }, tags: ['x', 'y'], none: null }, wrapped({ orderId: 'A1', _debug: 1 }))))
      .toEqual(['item id: 7\noptions: gift wrap: true\nnote:\n  a\n  b\ntags: x\ny', 'order id: A1']);
  });

  it('shows its words as they are', () => {
    expect(seen(did('shop__order', {}, wrapped('Ordered.')))).toEqual(['Ordered.']);
  });
});

it('a page stands with its title', () => {
  expect(seen(did('browser__browser_navigate', { url: 'https://a.example' }, wrapped({ title: 'Tea', url: 'https://a.example/' }))))
    .toEqual(['url: https://a.example', 'title: Tea\nurl: https://a.example/']);
});
