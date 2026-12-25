import { PackageChanges, settingAt, takeOver, withSettings } from '@/backend/services/packages/keepChanges';

const nightly = { name: 'Nightly', prompt: 'go', trigger: { type: 'schedule', cron: '0 0 * * *' } };

describe('what an update takes over', () => {
  it('brings what only the package changed, and keeps what only the person changed', () => {
    const here = { ...nightly, prompt: 'go, and say hello', trigger: { ...nightly.trigger, cron: '0 7 * * *', timezone: 'Europe/Berlin' } };
    const now = { ...nightly, name: 'Every night', trigger: { ...nightly.trigger, catchUp: true } };
    expect(takeOver(nightly, now, here)).toEqual({
      settings: { name: 'Every night', prompt: 'go, and say hello', trigger: { type: 'schedule', cron: '0 7 * * *', timezone: 'Europe/Berlin', catchUp: true } },
      kept: [], stays: [],
    });
  });

  it('keeps what the person added inside a setting at every depth when the package changes that setting', () => {
    const poll = (args: object) => ({ trigger: { type: 'mcp-poll', args } });
    expect(takeOver(poll({ q: 'a' }), poll({ q: 'b' }), poll({ q: 'a', region: 'eu' }))).toMatchObject({ settings: poll({ q: 'b', region: 'eu' }), kept: [] });
    expect(takeOver(poll({ q: 'a', in: { x: 1 } }), poll({ q: 'b', in: { x: 2, y: 3 } }), poll({ q: 'mine', in: { x: 1, z: 4 } }))).toMatchObject({
      settings: poll({ q: 'mine', in: { x: 2, y: 3, z: 4 } }), kept: [{ path: ['trigger', 'args', 'q'] }],
    });
  });

  it('keeps the setting of the person where both changed it, and says so', () => {
    const here = { ...nightly, trigger: { ...nightly.trigger, cron: '0 7 * * *' } };
    const now = { ...nightly, trigger: { ...nightly.trigger, cron: '0 3 * * *' } };
    expect(takeOver(nightly, now, here)).toEqual({ settings: here, kept: [{ path: ['trigger', 'cron'] }], stays: [] });
  });

  it('keeps what is there when nobody knows how it was, and says that too', () => {
    const now = { ...nightly, prompt: 'go now', folder: 'acme' };
    expect(takeOver(undefined, now, nightly)).toEqual({ settings: { ...nightly, folder: 'acme' }, kept: [{ path: ['prompt'], unknown: true }], stays: [] });
    expect(takeOver(undefined, nightly, nightly).kept).toEqual([]);
  });

  it('changes the way an automation starts as a whole', () => {
    const hook = { type: 'webhook', allowExternal: true };
    expect(takeOver(nightly, { trigger: hook }, nightly).settings).toEqual({ trigger: hook });
    const mine = { trigger: { ...nightly.trigger, cron: '0 7 * * *' } };
    expect(takeOver(nightly, { trigger: hook }, mine)).toEqual({ settings: mine, kept: [{ path: ['trigger'] }], stays: [] });
  });

  it('takes away what the package took away, but not what the person set there', () => {
    const before = { env: { REGION: 'eu', LEVEL: 'info' } };
    expect(takeOver(before, { env: {} }, { env: { REGION: 'eu', LEVEL: 'debug', MINE: 'x' } })).toEqual({
      settings: { env: { REGION: undefined, LEVEL: 'debug', MINE: 'x' } }, kept: [{ path: ['env', 'LEVEL'] }], stays: [],
    });
  });

  it('keeps all that only works together when one of it stays, or both changed something else of it', () => {
    const before = { name: 'one', baseUrl: 'https://a.example', window: 1 };
    const now = { name: 'two', baseUrl: 'https://b.example', window: 2 };
    const together = { decide: ['name', 'baseUrl'], follow: ['window'] };
    expect(takeOver(before, now, { ...before, name: 'mine' }, together)).toEqual({ settings: {}, kept: [{ path: ['name'] }], stays: ['name', 'baseUrl', 'window'] });
    const moved = { ...before, baseUrl: 'https://b.example' };
    expect(takeOver(before, moved, { ...before, name: 'mine' }, together)).toMatchObject({ settings: { name: 'mine', baseUrl: 'https://b.example' }, stays: [] });
    expect(takeOver(before, moved, { ...before, name: 'mine' }, { ...together, asOne: true })).toEqual({ settings: {}, kept: [{ path: ['name'] }], stays: ['name', 'baseUrl'] });
    expect(takeOver(before, { ...before, window: 3 }, { ...before, name: 'mine' }, together)).toMatchObject({ settings: { name: 'mine' }, kept: [], stays: [] });
    expect(takeOver(before, { ...before, window: 3 }, { ...before, name: 'mine' }, together).settings).not.toHaveProperty('window');
    expect(takeOver(before, now, before, { ...together, asOne: true })).toEqual({ settings: now, kept: [], stays: [] });
  });

  it('brings a new version of a program into the arguments the person changed', () => {
    expect(takeOver({ args: ['-y', 'files@1', '/home'] }, { args: ['-y', 'files@2', '/home'] }, { args: ['-y', 'files@1', '/work'] }))
      .toEqual({ settings: { args: ['-y', 'files@2', '/work'] }, kept: [], stays: [] });
  });

  it('knows a text again that holds a key, and writes it anew with the key of today', () => {
    const text = { prompt: 'Use {{secret.KEY}} here.' };
    expect(takeOver(text, text, { prompt: 'Use k-1 here.' })).toEqual({ settings: text, kept: [], stays: [] });
    expect(takeOver(text, text, { prompt: 'Use k-1 there.' })).toEqual({ settings: { prompt: 'Use k-1 there.' }, kept: [], stays: [] });
    const changes = new PackageChanges();
    changes.remember({ type: 'plannedExecution', id: 'a', name: 'A' }, text, { kept: [{ path: ['prompt'] }], stays: [] });
    expect([changes.kept, changes.told]).toEqual([{}, [expect.objectContaining({ canTake: false })]]);
  });
});

it('changes only the settings that are taken', () => {
  const settings = { args: ['a', 'b'], env: { X: '1', Y: '2' }, folder: 'mine' };
  expect(settingAt(settings, ['args', '1'])).toBe('b');
  expect(withSettings(settings, [{ path: ['args', '1'], value: 'c' }, { path: ['env', 'X'], value: '3' }, { path: ['env', 'Y'], value: undefined }]))
    .toEqual({ args: ['a', 'c'], env: { X: '3' } });
  const deep = { trigger: { args: { q: 'a', in: { x: 1 } } } };
  expect(settingAt(deep, ['trigger', 'args', 'in', 'x'])).toBe(1);
  expect(withSettings(deep, [{ path: ['trigger', 'args', 'in', 'x'], value: 2 }])).toEqual({ trigger: { args: { q: 'a', in: { x: 2 } } } });
  expect(deep.trigger.args.in.x).toBe(1);
});
