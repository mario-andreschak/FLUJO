/**
 * Ultracode workflow scripts (#1706): `export const meta = {…}` is read as a
 * pure literal without running anything, and import is refused.
 */
import { readFileSync } from 'node:fs';
import { parseWorkflowScript } from '@/backend/execution/flow/ultracode/workflowScript';
import { scanWorkflowCode, scanWorkflowMetaStart } from '@/shared/workflowScript';

const ok = (script: string) => {
  const parsed = parseWorkflowScript(script);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed;
};

const legacyMetaStart = (script: string) => /^(?:\s|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)*export\s+const\s+meta\s*=\s*/.exec(script)?.[0].length;
const legacyCodeOnly = (script: string) => script.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|`(?:\\[\s\S]|[^\\`])*`|"(?:\\.|[^\\"\n])*"|'(?:\\.|[^\\'\n])*'/g,
  (match) => match.replace(/[^\n]/g, ' '));

describe('code scan', () => {
  it('blanks the same generated strings and comments as the previous check', () => {
    const fragments = [
      '', 'code', '\n', '\r', '\u2028', '\u2029', '\\', '/**/', '/* block */', '/* unclosed', '*/', '// line\n', '// end',
      '`text`', '`escaped \\` text`', '`unclosed', '"text"', '"escaped \\" text"', '"unclosed\n',
      "'text'", "'escaped \\' text'", "'unclosed\n",
    ];
    for (const first of fragments) {
      for (const second of fragments) {
        for (const third of fragments) {
          const script = first + second + third;
          expect(scanWorkflowCode(script).code).toBe(legacyCodeOnly(script));
        }
      }
    }
  });

  it('takes a linear number of steps on repeated unclosed comment openings', () => {
    const script = '/*a'.repeat(66_000);
    const scan = scanWorkflowCode(script);
    expect(scan.code).toBe(script);
    expect(scan.steps).toBeLessThanOrEqual(script.length * 4);
    expect(parseWorkflowScript(script)).toMatchObject({ ok: false, error: expect.stringContaining('starts with') });
  });
});

describe('script start', () => {
  it('accepts and refuses the same generated and checked-in starts as the previous check', () => {
    const trivia = ['', ' ', '\n', '\t', '\r\n', '// note\n', '// note\r\n', '/**/', '/* block */', '/* */ ignored */', '/* unclosed', 'word'];
    const declarations = [
      "export const meta = { name: 'x' };",
      "export\tconst\nmeta\r\n=\t{ name: 'x' };",
      "export const metadata = { name: 'x' };",
    ];
    const generated: string[] = [];
    for (const first of trivia) {
      for (const second of trivia) {
        for (const third of trivia) {
          for (const declaration of declarations) generated.push(first + second + third + declaration);
        }
      }
    }

    const workflowEngine = readFileSync('__tests__/flow/workflowEngine.test.ts', 'utf8');
    const firstJourney = readFileSync('scripts/first-journey/ultracode-check.mjs', 'utf8');
    const guide = readFileSync('docs/features/ultracode.md', 'utf8');
    const checkedIn = [workflowEngine, firstJourney]
      .flatMap((source) => [...source.matchAll(/`(export const meta = [^`]+)`/g)].map((match) => match[1]))
      .concat([...guide.matchAll(/```js\r?\n(export const meta = [\s\S]*?)```/g)].map((match) => match[1]));
    expect(checkedIn.length).toBeGreaterThan(10);

    for (const script of [...generated, ...checkedIn]) {
      expect(scanWorkflowMetaStart(script).end).toBe(legacyMetaStart(script));
    }
  });

  it('takes a linear number of steps on a long hostile comment', () => {
    const script = `/*${'*//*'.repeat(40_000)}x`;
    const scan = scanWorkflowMetaStart(script);
    expect(scan.end).toBeUndefined();
    expect(scan.steps).toBeLessThanOrEqual(script.length * 3);
    expect(parseWorkflowScript(script)).toMatchObject({ ok: false, error: expect.stringContaining('starts with') });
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
