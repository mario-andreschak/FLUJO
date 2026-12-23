/**
 * Ultracode workflow scripts (#1706): `export const meta = {…}` is read as a
 * pure literal without running anything, and import is refused.
 */
import { parseWorkflowScript } from '@/backend/execution/flow/ultracode/workflowScript';
import { MAX_WORKFLOW_SCRIPT_CHARS } from '@/shared/workflowScript';

const ok = (script: string) => {
  const parsed = parseWorkflowScript(script);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed;
};

describe('reading a script', () => {
  const meta = "export const meta = { name: 'x', description: 'y' };\n";

  it('looks for import only in code, not in texts and comments', () => {
    for (const text of ["// import('a')", "/* import('a') */", '"import(1)"', "'it\\'s import(1)'", '`\n import(1) \\` `']) {
      expect(parseWorkflowScript(`${meta}${text}\nreturn 1;`)).toMatchObject({ ok: true });
      expect(parseWorkflowScript(`${meta}${text}\nimport('a');`)).toMatchObject({ ok: false, error: expect.stringContaining('import()') });
    }
  });

  it('sees an import behind a quote that belongs to no text', () => {
    expect(parseWorkflowScript(`${meta}const quote = /"/; import('a');`)).toMatchObject({ ok: false, error: expect.stringContaining('import()') });
  });

  it('allows blanks and comments before meta, nothing else', () => {
    for (const before of ['', '\r\n\t ', '// note\r\n', '/* a */ /* b\n */\n// c\n']) expect(parseWorkflowScript(before + meta)).toMatchObject({ ok: true });
    for (const before of ['word ', '/* open ', '/* */ text */', '// note ']) expect(parseWorkflowScript(before + meta)).toMatchObject({ ok: false, error: expect.stringContaining('starts with') });
  });

  it.each([
    ['open comments', '/*a'], ['comment ends', '*//*'], ['quotes', '"'], ['escaped quotes', '\\"'], ['backticks', '\\`'],
    ['mixed quotes', '"\'`\\'], ['blank lines', ' \n'], ['line comments', '//\n'],
  ])('answers at once for a longest script full of %s', (_, piece) => {
    const fill = (start: string) => (start + piece.repeat(MAX_WORKFLOW_SCRIPT_CHARS)).slice(0, MAX_WORKFLOW_SCRIPT_CHARS);
    const started = performance.now();
    for (const start of ['', '/*', '"', '`', meta]) parseWorkflowScript(fill(start));
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});

describe('meta', () => {
  it('reads name, description and phases from a pure literal', () => {
    const parsed = ok(`// A review
export const meta = {
  name: 'Review the release',
  description: "Checks every change",
  phases: [{ title: 'Research', detail: 'read the diff' }, 'Check', { title: \`Write\` },],
};
const notes = await agent('look');
return notes;`);
    expect(parsed.meta).toEqual({
      name: 'Review the release',
      description: 'Checks every change',
      phases: [{ title: 'Research', detail: 'read the diff' }, { title: 'Check' }, { title: 'Write' }],
    });
    expect(parsed.body.trimStart().startsWith('const meta = {')).toBe(true);
    expect(parsed.body).toContain("await agent('look')");
    expect(parsed.body).not.toContain('export');
  });

  it('accepts numbers, booleans, null, escapes and comments inside the literal', () => {
    const parsed = ok(`export const meta = { name: 'A \\u0041 "quoted" \\n one', /* note */ size: -1.5e2, flag: true, none: null, list: [1, 'two'] }; return 1;`);
    expect(parsed.meta.name).toBe('A A "quoted" \n one');
  });

  it('refuses meta that would run code', () => {
    for (const literal of ["{ name: makeName() }", "{ name: 'x', phases: phases }", "{ name: `x ${y}` }", "{ ...base, name: 'x' }", "{ ['name']: 'x' }", "{ __proto__: {}, name: 'x' }"]) {
      expect(parseWorkflowScript(`export const meta = ${literal};`)).toMatchObject({ ok: false });
    }
  });

  it('needs meta first, with a name and titled phases', () => {
    expect(parseWorkflowScript("const x = 1; export const meta = { name: 'late' };")).toMatchObject({ ok: false, error: expect.stringContaining('starts with') });
    expect(parseWorkflowScript('export const meta = { description: "no name" };')).toMatchObject({ ok: false, error: expect.stringContaining('"name"') });
    expect(parseWorkflowScript("export const meta = { name: 'x', phases: [{ detail: 'no title' }] };")).toMatchObject({ ok: false, error: expect.stringContaining('title') });
    expect(parseWorkflowScript('')).toMatchObject({ ok: false });
  });
});

describe('what a script may not do', () => {
  it('refuses import, import() and require(), but not the words inside texts or comments', () => {
    expect(parseWorkflowScript("export const meta = { name: 'x' }; const fs = await import('fs');")).toMatchObject({ ok: false, error: expect.stringContaining('import()') });
    expect(parseWorkflowScript("import fs from 'fs';\nexport const meta = { name: 'x' };")).toMatchObject({ ok: false });
    expect(parseWorkflowScript("export const meta = { name: 'x' }; require('fs');")).toMatchObject({ ok: false, error: expect.stringContaining('require') });
    expect(parseWorkflowScript("export const meta = { name: 'x' };\n// import('fs') is not allowed\nawait agent('please do not import(anything)');")).toMatchObject({ ok: true });
  });

  it('allows only meta to be exported', () => {
    expect(parseWorkflowScript("export const meta = { name: 'x' };\nexport const other = 1;")).toMatchObject({ ok: false, error: expect.stringContaining('Only `meta`') });
  });
});
