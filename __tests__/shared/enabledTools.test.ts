import { mayUseTool } from '@/shared/utils/enabledTools';

describe('Which tools of an app a step may use', () => {
  it('is all of them while nobody has made a choice, and only the chosen ones after that', () => {
    expect(mayUseTool(undefined, 'read')).toBe(true);
    expect(mayUseTool([], 'read')).toBe(false);
    expect(mayUseTool(['read'], 'read')).toBe(true);
    expect(mayUseTool(['read'], 'write')).toBe(false);
  });
});
