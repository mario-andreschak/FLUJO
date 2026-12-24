import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const source = (relativePath: string) => path.join(process.cwd(), relativePath);

describe('stable app chrome', () => {
  it('does not keep a scroll-driven compact chrome hook', () => {
    expect(existsSync(source('src/frontend/hooks/useCompactAppChrome.ts'))).toBe(false);
    const wrapper = readFileSync(source('src/frontend/components/AppWrapper.tsx'), 'utf8');
    expect(wrapper).not.toContain('useCompactAppChrome');
  });

  it('renders route changes directly without an animated stage', () => {
    expect(existsSync(source('src/frontend/components/shared/RouteStage.tsx'))).toBe(false);
    const wrapper = readFileSync(source('src/frontend/components/AppWrapper.tsx'), 'utf8');
    expect(wrapper).not.toContain('RouteStage');
  });
});
