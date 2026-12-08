import { readFileSync } from 'node:fs';
import path from 'node:path';

describe('flow canvas colour scheme', () => {
  const css = readFileSync(path.join(process.cwd(), 'src/app/globals.css'), 'utf8');

  it("makes canvases follow FLUJO's light/dark choice instead of the computer's", () => {
    const xyflowImport = css.indexOf("@import '@xyflow/react/dist/style.css'");
    const inheritRule = css.search(/\.react-flow:not\(\.dark\):not\(\.light\)\s*\{\s*color-scheme:\s*inherit;/);

    expect(xyflowImport).toBeGreaterThanOrEqual(0);
    expect(inheritRule).toBeGreaterThan(xyflowImport);
  });

  it('sets the scheme FLUJO picks on the page root for both themes', () => {
    expect(css).toMatch(/:root\s*\{[^}]*color-scheme:\s*light;/);
    expect(css).toMatch(/:root\.dark-theme\s*\{[^}]*color-scheme:\s*dark;/);
  });
});
