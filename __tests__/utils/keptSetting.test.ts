import { keptSetting } from '@/utils/keptSetting';

const MINUTE = 60_000;

function slowReads() {
  const waiting: Array<(value: string) => void> = [];
  const setting = keptSetting('test-setting', MINUTE, () => new Promise<string>((resolve) => { waiting.push(resolve); }));
  return { setting, waiting };
}

afterEach(() => {
  slowReads().setting.forget();
  jest.restoreAllMocks();
});

it('is not read again while it is kept, and read again later', async () => {
  const { setting, waiting } = slowReads();
  const first = setting.get();
  waiting[0]('one');
  expect([await first, await setting.get()]).toEqual(['one', 'one']);
  expect(waiting).toHaveLength(1);

  jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 2 * MINUTE);
  const later = setting.get();
  waiting[1]('two');
  expect(await later).toBe('two');
});

it('stays what was saved when a read that began before the save ends after it', async () => {
  const { setting, waiting } = slowReads();
  const early = setting.get();
  setting.saved('new');
  waiting[0]('old');
  expect([await early, await setting.get()]).toEqual(['new', 'new']);
});

it('stays what was saved also when the kept value was too old and is being read again', async () => {
  const { setting, waiting } = slowReads();
  setting.saved('older');
  jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 2 * MINUTE);
  const early = setting.get();
  setting.saved('new');
  waiting[0]('older');
  expect([await early, await setting.get()]).toEqual(['new', 'new']);
});
