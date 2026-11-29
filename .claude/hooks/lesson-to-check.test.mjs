import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { REMINDER, reminderFor } from './lesson-to-check.mjs';

const memory = 'C:\\Users\\Moe\\.claude\\projects\\C--Users-Moe-Documents-GitHub-FLUJO\\memory\\dependabot-bundle-merge.md';

test('writing or editing a memory note gets the reminder', () => {
  for (const tool_name of ['Write', 'Edit', 'MultiEdit']) {
    assert.equal(reminderFor({ tool_name, tool_input: { file_path: memory } })?.hookSpecificOutput.additionalContext, REMINDER);
  }
  assert.ok(reminderFor({ tool_name: 'Write', tool_input: { file_path: '/home/a/.claude/projects/x/memory/note.md' } }));
});

test('the memory index, other files and other tools pass quietly', () => {
  assert.equal(reminderFor({ tool_name: 'Edit', tool_input: { file_path: memory.replace('dependabot-bundle-merge.md', 'MEMORY.md') } }), undefined);
  assert.equal(reminderFor({ tool_name: 'Write', tool_input: { file_path: 'C:\\repo\\docs\\memory\\note.md' } }), undefined);
  assert.equal(reminderFor({ tool_name: 'Read', tool_input: { file_path: memory } }), undefined);
  assert.equal(reminderFor(undefined), undefined);
});

test('the hook prints Claude Code hook output for a memory write and nothing otherwise', () => {
  const hook = fileURLToPath(new URL('./lesson-to-check.mjs', import.meta.url));
  const run = (event) => spawnSync(process.execPath, [hook], { input: JSON.stringify(event), encoding: 'utf8' });
  const hit = run({ tool_name: 'Write', tool_input: { file_path: memory } });
  assert.equal(hit.status, 0);
  assert.equal(JSON.parse(hit.stdout).hookSpecificOutput.hookEventName, 'PostToolUse');
  const miss = run({ tool_name: 'Write', tool_input: { file_path: 'C:\\repo\\src\\a.ts' } });
  assert.equal(miss.status, 0);
  assert.equal(miss.stdout, '');
  const broken = spawnSync(process.execPath, [hook], { input: 'not json', encoding: 'utf8' });
  assert.equal(broken.status, 0);
});
