import type { ReactElement } from 'react';
import { render } from '@testing-library/react';
import { ThemeProvider } from '@mui/material/styles';
import { emptyTotals, numbersOf, summaryOf } from '@/backend/services/statistics/numbers';
import { AllowanceProvider } from '@/frontend/contexts/AllowanceContext';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import { ownTimeZone, todayIn } from '@/frontend/services/statistics';
import { createAppTheme } from '@/frontend/utils/muiTheme';
import type { ModelAllowance } from '@/shared/types/model/allowance';
import type {
  StatisticsAggregateResponse, StatisticsNumbers, StatisticsRankingRow, StatisticsSummary, StatisticsUsageResponse,
} from '@/shared/types/statistics';

export const TODAY = todayIn(ownTimeZone());
const range = { from: TODAY, to: TODAY };

export const tokens = (totalTokens: number) => ({ inputTokens: totalTokens, outputTokens: 0, totalTokens, cachedInputTokens: 0, cacheWriteTokens: 0 });
export const summary = (known: Partial<StatisticsSummary> = {}): StatisticsSummary => ({ ...summaryOf(emptyTotals()), ...known });
export const row = (id: string, known: Partial<StatisticsRankingRow> = {}): StatisticsRankingRow =>
  ({ ...(numbersOf(emptyTotals()) as StatisticsNumbers), id, name: id, ...known });

export const usage = (known: Partial<StatisticsUsageResponse> = {}): StatisticsUsageResponse => ({
  range, timeZone: ownTimeZone(), filters: {}, firstDay: '2026-01-05',
  total: summary({ runs: 3, successes: 3, usage: tokens(1_200_000) }), daily: [], costs: [], by: 'models', rows: [], ...known,
});

const RANKINGS = {
  flows: [], plannedExecutions: [], models: [], providers: [], credentials: [], nodes: [], tools: [], subflows: [], revisions: [], apps: [],
  machines: [], personas: [], people: [],
} satisfies StatisticsAggregateResponse['rankings'];
export const aggregate = (
  { rankings, ...known }: Partial<Omit<StatisticsAggregateResponse, 'rankings'>> & { rankings?: Partial<StatisticsAggregateResponse['rankings']> } = {},
): StatisticsAggregateResponse => ({
  range, timeZone: ownTimeZone(), filters: {}, firstDay: '2026-01-05', summary: summary({ runs: 3, successes: 2, errors: 1 }), daily: [], ...known, rankings: { ...RANKINGS, ...rankings },
});

export const plan = (modelId: string, known: Partial<ModelAllowance> = {}): ModelAllowance => ({
  modelId, provider: 'claude', billing: 'subscription', accountGroup: modelId, status: 'available', observedAt: new Date().toISOString(),
  source: 'claude-oauth-usage', windows: [], ...known,
} as ModelAllowance);

/** Answers the page's requests: `statistics` for its numbers, `plans` for what is left, `checked` for what a new check of the plans finds. */
export function answers(statistics: (address: URL) => unknown, plans: ModelAllowance[] | 'unreadable' = [], checked: Promise<ModelAllowance[]> | ModelAllowance[] | 'unreadable' = plans) {
  const asked: URL[] = [];
  global.fetch = jest.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
    const address = new URL(String(input), 'http://localhost');
    if (address.pathname === '/api/model/allowance') {
      const models = await (options?.method === 'POST' ? checked : plans);
      return { ok: models !== 'unreadable', status: 200, json: async () => ({ models, observedAt: new Date().toISOString() }) } as Response;
    }
    asked.push(address);
    const answer = statistics(address);
    return { ok: answer !== undefined, status: answer === undefined ? 500 : 200, json: async () => answer ?? {} } as Response;
  }) as typeof fetch;
  return asked;
}

/** Shows a page at the address and with the history the window has. */
export function renderAgain(page: ReactElement) {
  return render(
    <I18nProvider>
      <ThemeProvider theme={createAppTheme('light')}><AllowanceProvider>{page}</AllowanceProvider></ThemeProvider>
    </I18nProvider>,
  );
}

export function renderAt(address: string, page: ReactElement) {
  window.history.replaceState(null, '', address);
  return renderAgain(page);
}
