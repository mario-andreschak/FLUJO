import { stepLineOf, type StepFacts } from '@/shared/utils/stepLineOf';
import { translate } from '@/frontend/i18n/messages';

const folder = 'C:\\work\\shop';

function say(toolName: string, args?: object | string, more: Partial<StepFacts> = {}): string {
  const { key, values } = stepLineOf({
    toolName, arguments: typeof args === 'object' ? JSON.stringify(args) : args, ...more,
  }, folder);
  return translate('en', key, values);
}

describe('stepLineOf', () => {
  it.each<[string, string, object | string | undefined, string]>([
    ['Claude', 'Read', { file_path: 'C:\\work\\shop\\src\\app\\page.tsx' }, 'Read src/app/page.tsx'],
    ['Claude', 'Write', { file_path: '/home/me/notes.md', content: 'x' }, 'Wrote notes.md'],
    ['Claude', 'Edit', { file_path: 'c:/work/shop/a.ts', old_string: 'a' }, 'Changed a.ts'],
    ['Claude', 'Bash', { command: 'cd /work && npm test', description: 'Run tests' }, 'Ran npm test'],
    ['Claude', 'Grep', { pattern: 'cacheKey', path: 'src' }, 'Searched for cacheKey'],
    ['Claude', 'Glob', { pattern: '**/*.ts' }, 'Searched for **/*.ts'],
    ['Claude', 'WebSearch', { query: 'cache key' }, 'Searched the web for cache key'],
    ['Claude', 'WebFetch', { url: 'https://example.com/docs/?a=1', prompt: 'x' }, 'Opened example.com/docs'],
    ['Claude', 'TodoWrite', { todos: [] }, 'Updated the to-do list'],
    ['Claude', 'Task', { description: 'Look at the tests', prompt: 'x' }, 'Asked helper Look at the tests'],
    ['Claude', 'mcp__github__create_issue', { title: 'x' }, 'Used create issue in github'],
    ['Codex', 'shell', { command: ['bash', '-lc', 'npm run build'] }, 'Ran npm run build'],
    ['Codex', 'exec_command', { cmd: 'git status' }, 'Ran git status'],
    ['Codex', 'apply_patch', '*** Begin Patch\n*** Update File: src/a.ts\n@@\n*** End Patch', 'Changed src/a.ts'],
    ['Codex', 'apply_patch', { input: '*** Update File: a.ts\n*** Add File: b.ts\n' }, 'Changed files'],
    ['Codex', 'update_plan', { plan: [] }, 'Updated the to-do list'],
    ['Antigravity', 'view_file', { AbsolutePath: 'C:/work/shop/src/b.ts' }, 'Read src/b.ts'],
    ['Antigravity', 'run_command', { CommandLine: 'npm ci', Cwd: 'C:/work/shop' }, 'Ran npm ci'],
    ['Antigravity', 'grep_search', { Query: 'cacheKey', SearchPath: 'C:/work/shop' }, 'Searched for cacheKey'],
    ['Antigravity', 'list_dir', { DirectoryPath: 'C:/work/shop/src' }, 'Looked into src'],
    ['Antigravity', 'write_to_file', { TargetFile: 'C:/work/shop/c.ts' }, 'Wrote c.ts'],
    ['Antigravity', 'read_url_content', { Url: 'https://example.com' }, 'Opened example.com'],
    ['FLUJO', 'filesystem__read_file', { path: 'src/d.ts' }, 'Read src/d.ts'],
    ['FLUJO', 'filesystem__read_file', { paths: ['one.ts'] }, 'Read one.ts'],
    ['FLUJO', 'filesystem__read_file', { paths: ['one.ts', 'two.ts'] }, 'Read files'],
    ['FLUJO', 'filesystem__dir_tree', {}, 'Looked into a folder'],
    ['FLUJO', 'filesystem__create_directory', { path: 'src/new' }, 'Created folder src/new'],
    ['FLUJO', 'filesystem__move', { source: 'c:/work/shop/old/march.txt', destination: 'c:/work/shop/new/march.txt' }, 'Changed old/march.txt'],
    ['FLUJO', 'bash__run', { command: '# the tests\nexport CI=1; npm test' }, 'Ran npm test'],
    ['FLUJO', 'bash__wait', { id: '1' }, 'Waited for a command'],
    ['FLUJO', 'bash__kill', { id: '1' }, 'Stopped a command'],
    ['FLUJO', 'flujo__call_mcp_tool', { server: 'files', tool: 'read_file', args: { path: 'e.ts' } }, 'Read e.ts'],
    ['FLUJO', 'flujo__call_mcp_tool', { server: 'crm', tool: 'start', args: '{}' }, 'Used start in crm'],
    ['FLUJO', 'call_tool', { name: 'bash__run', arguments: { command: 'ls' } }, 'Ran ls'],
    ['FLUJO', 'flujo__discover_capabilities', {}, 'Looked for tools'],
    ['FLUJO', 'flujo-browser__browser_click', { ref: 'e1' }, 'Used the browser'],
    ['FLUJO', 'question', { questions: [] }, 'Asked you'],
    ['FLUJO', 'context_summary', undefined, 'Summarized earlier messages for the AI'],
    ['FLUJO', 'run_workflow', { script: 'x' }, 'Let several helpers work'],
    ['FLUJO', 'team_start', { goal: 'x' }, 'Started an AI team'],
    ['FLUJO', 'run_tool_script', { code: 'x' }, 'Ran a script'],
    ['FLUJO', 'call_subflow_test_reader', { prompt: 'x' }, 'Asked helper test reader'],
    ['FLUJO', 'handoff_to_write_it_up', {}, 'Went on to write it up'],
    ['FLUJO', 'handoff_to_finish_node', {}, 'Went on to the next step'],
    ['another app', 'whatsapp__start', { chat: '1' }, 'Used start in whatsapp'],
    ['another app', 'chess__move', { source: 'e2', destination: 'e4' }, 'Used move in chess'],
    ['an AI over a key', 'mcp_run_1w1ocya', { command: 'echo hello' }, 'Ran echo hello'],
    ['an AI over a key', 'mcp_create_issue_0k2', {}, 'Used create issue'],
    ['an old chat', '_-_-_files_-_-_read_file', { path: 'src/f.ts' }, 'Read src/f.ts'],
    ['nobody', 'make_picture_x7', undefined, 'Used a tool'],
  ])('%s: %s', (_, toolName, args, sentence) => {
    expect(say(toolName, args)).toBe(sentence);
  });

  it('knows the helper and the app by what the message says', () => {
    expect(say('subflow', undefined, { helperName: 'Tester' })).toBe('Asked helper Tester');
    expect(say('subflow')).toBe('Asked a helper');
    expect(say('start', {}, { app: 'crm' })).toBe('Used start in crm');
    expect(say('mcp_add_server', {}, { app: 'flujo' })).toBe('Used mcp add server in flujo');
  });

  it('reads arguments whose end is missing, at every length', () => {
    const args = JSON.stringify({ path: 'C:\\work\\shop\\new "file".ts', content: `line\n${'x'.repeat(50)}\\` });
    expect(say('write_file', `${args.slice(0, 60)}\n\n[arguments preview]`)).toBe('Wrote new "file".ts');
    for (let end = 0; end <= args.length; end += 1) {
      expect(say('write_file', args.slice(0, end))).toMatch(/^(Wrote|Changed files)/);
    }
  });

  it('names a file outside the folder without the way to it', () => {
    expect(say('read_file', { path: '/etc/hosts' })).toBe('Read hosts');
    expect(translate('en', 'chat.step.read', stepLineOf({ toolName: 'Read', arguments: '{"file_path":"/a/b.ts"}' }).values))
      .toBe('Read b.ts');
  });
});
