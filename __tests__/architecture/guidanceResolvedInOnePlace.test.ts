import fs from 'node:fs';
import path from 'node:path';

/**
 * The guidance level is decided in one place, `resolveModelGuidance` in
 * src/shared/types/model/guidance.ts, so model settings, the step preview and
 * the run always agree (#1701). Code elsewhere asks that function; it never
 * reads the evidence rows or model names itself.
 */
const SRC = path.join(__dirname, '..', '..', 'src');
const GUIDANCE = path.join('shared', 'types', 'model', 'guidance.ts');
const EVIDENCE = path.join('shared', 'types', 'model', 'guidanceEvidence.ts');

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return /\.(?:ts|tsx|mjs|js)$/.test(entry.name) ? [full] : [];
  });
}

const files = sourceFiles(SRC).map((file) => ({ file: path.relative(SRC, file), text: fs.readFileSync(file, 'utf8') }));
const using = (pattern: RegExp) => files.filter(({ text }) => pattern.test(text)).map(({ file }) => file).sort();

describe('the guidance level is resolved in one place (#1701)', () => {
  it('reads the evidence rows only inside guidance.ts', () => {
    expect(using(/\bGUIDANCE_EVIDENCE\b/)).toEqual([GUIDANCE, EVIDENCE].sort());
  });

  it('decides small names, own servers and route groups only inside guidance.ts', () => {
    expect(using(/\b(?:smallModelNamePart|guidanceRouteGroup)\b/).filter((file) => file !== GUIDANCE)).toEqual([]);
    expect(using(/\bmodel\??\.guidance\s*[!=]==\s*'(?:full|light)'/).filter((file) => file !== GUIDANCE)).toEqual([]);
  });

  it('asks resolveModelGuidance for the run and for the step preview', () => {
    const callers = using(/\bresolveModelGuidance\(/);
    expect(callers).toEqual(expect.arrayContaining([
      path.join('backend', 'services', 'model', 'catalogAdmission.ts'),
      path.join('backend', 'utils', 'PromptRenderer.ts'),
    ]));
  });
});
