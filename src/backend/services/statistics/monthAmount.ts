import type { MonthAmount, MonthSpending } from '@/shared/types/monthAmount';
import { StorageKey } from '@/shared/types/storage';
import { createLogger } from '@/utils/logger';
import { oneAfterTheOther } from '@/utils/oneAfterTheOther';
import { loadItem, runInWriteChain, saveItem } from '@/utils/storage/backend';
import { getCurrentWorkspace } from '@/utils/workspace';
import { tellChange } from '@/utils/workspaceChanges';
import { totalsOf } from './aggregation';
import { numbersOf } from './numbers';
import { localDay, startOfDay } from './timeZones';

const log = createLogger('backend/services/statistics/monthAmount');

interface Stored {
  amount?: MonthAmount;
  /** The month in which the amount was spent, and whether the person knows. */
  reached?: { month: string; isSeen?: true };
}

const read = () => loadItem<Stored>(StorageKey.MONTH_AMOUNT, {});
const change = (next: (stored: Stored) => Stored) => runInWriteChain(StorageKey.MONTH_AMOUNT, async () => {
  await saveItem(StorageKey.MONTH_AMOUNT, next(await read()));
  tellChange('usage');
});

const nextMonth = (month: string): string => {
  const first = new Date(`${month}-01T00:00:00Z`);
  first.setUTCMonth(first.getUTCMonth() + 1);
  return first.toISOString().slice(0, 10);
};

async function spentIn(month: string, today: string, timeZone: string): Promise<number> {
  const { totals } = await totalsOf({ range: { from: `${month}-01`, to: today }, timeZone }, []);
  return numbersOf(totals.total).cost?.usd ?? 0;
}

/** Notes the first time in a month that the amount is spent, and lets the automations rest when the person wants that. */
async function look(): Promise<void> {
  const { amount, reached } = await read();
  if (!amount) return;
  const today = localDay(Date.now(), amount.timeZone);
  const month = today.slice(0, 7);
  if (reached?.month === month || await spentIn(month, today, amount.timeZone) < amount.usd) return;
  if (amount.pausesAutomations) {
    const { getSchedulerService } = await import('@/backend/services/scheduler');
    await getSchedulerService().pauseUntil(new Date(startOfDay(nextMonth(month), amount.timeZone)));
  }
  await change(stored => ({ ...stored, reached: { month } }));
}

const turns = new Map<string, Promise<void>>();
const waiting = new Set<string>();

/** An AI service reported a price. However many do before the turn begins, it looks once. */
export function lookAtMonthAmount(): Promise<void> {
  const workspace = getCurrentWorkspace();
  if (waiting.has(workspace)) return turns.get(workspace)!;
  waiting.add(workspace);
  return oneAfterTheOther(turns, workspace, async () => {
    waiting.delete(workspace);
    await look();
  }).catch(error => log.warn('Could not compare what was spent with the amount of the month. The next price looks again.', error));
}

export async function setMonthAmount(amount: MonthAmount | undefined): Promise<void> {
  await change(() => (amount ? { amount } : {}));
  await lookAtMonthAmount();
  const { amount: now, reached } = await read();
  if (now?.pausesAutomations && reached) return;
  const { getSchedulerService } = await import('@/backend/services/scheduler');
  await getSchedulerService().endPauseUntil();
}

export const seeMonthAmount = () => change(stored =>
  (stored.reached ? { ...stored, reached: { ...stored.reached, isSeen: true } } : stored));

export async function monthSpending(timeZone: string, isForYou: boolean): Promise<MonthSpending> {
  const { amount, reached } = await read();
  const zone = amount?.timeZone ?? timeZone;
  const today = localDay(Date.now(), zone);
  const month = today.slice(0, 7);
  return {
    month, usd: await spentIn(month, today, zone), isForYou,
    ...(amount ? { amount } : {}),
    ...(reached?.month === month && !reached.isSeen ? { isNews: true } : {}),
  };
}
