import { request } from '@/frontend/utils/request';
import type { MonthAmount, MonthSpending } from '@/shared/types/monthAmount';
import { ownTimeZone } from '.';

const ADDRESS = '/api/statistics/month';

export const monthSpendingAddress = () => `${ADDRESS}?timeZone=${encodeURIComponent(ownTimeZone())}`;

export const saveMonthAmount = (amount: Partial<Omit<MonthAmount, 'timeZone' | 'usd'>> & { usd: number | null }) =>
  request<MonthSpending>(ADDRESS, 'PUT', { ...amount, timeZone: ownTimeZone() });

export const closeMonthNote = () => request<MonthSpending>(ADDRESS, 'PUT', { isSeen: true, timeZone: ownTimeZone() });
