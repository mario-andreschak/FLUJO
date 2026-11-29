#!/usr/bin/env node
// Claude Code PostToolUse hook: when a session writes a memory note, remind it that a lesson a
// program could check belongs in a check (AGENTS.md "Corrections become checks"), not in the note.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REMINDER = 'You just saved a memory note. If it tells a future run to check or remember something a program '
  + 'could check (versions, file contents, formats, commands, limits), make it a check instead: a lint rule, test or '
  + 'npm run check plus a file in docs/corrections/ (AGENTS.md "Corrections become checks", skill `correct`). '
  + 'Keep the note for preferences and judgment calls, or as a one-line pointer to the check.';

const MEMORY_NOTE = /[\\/]\.claude[\\/]projects[\\/][^\\/]+[\\/]memory[\\/](?!MEMORY\.md$)[^\\/]+\.md$/i;

export function reminderFor(event) {
  const file = event?.tool_input?.file_path;
  if (!['Write', 'Edit', 'MultiEdit'].includes(event?.tool_name) || typeof file !== 'string' || !MEMORY_NOTE.test(file)) return undefined;
  return { hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: REMINDER } };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let input = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => { input += chunk; });
  process.stdin.on('end', () => {
    let event;
    try {
      event = JSON.parse(input);
    } catch {
      return;
    }
    const output = reminderFor(event);
    if (output) process.stdout.write(JSON.stringify(output));
  });
}
