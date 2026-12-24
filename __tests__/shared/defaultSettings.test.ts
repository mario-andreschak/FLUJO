import { createDefaultSettings } from '@/shared/config/defaultSettings';

describe('fresh-install settings', () => {
  it('holds no feature switches (#1449)', () => {
    expect(createDefaultSettings()).toEqual({ speech: { enabled: true }, update: { checkOnStartup: false } });
  });

  it('returns independent settings objects', () => {
    const first = createDefaultSettings();
    const second = createDefaultSettings();

    expect(first).not.toBe(second);
    expect(first.speech).not.toBe(second.speech);
  });
});
