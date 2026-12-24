import { useI18n } from '@/frontend/contexts/I18nContext';
import { tightestLimit, type AllowanceWindow, type ModelAllowance } from '@/shared/types/model/allowance';

const PROVIDER_NAMES: Record<string, string> = { claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity' };

/** How the accounts behind the plans are called and what is known about them, in the person's language. */
export function useAllowanceWords(accounts: readonly ModelAllowance[], now: number) {
  const { t, formatNumber, locale } = useI18n();
  const accountKey = (row: ModelAllowance) => `${row.provider}:${row.accountGroup ?? row.modelId}`;
  /** Several accounts with one provider are told apart by a number. */
  const accountNumber = (row: ModelAllowance) => {
    const sameProvider = accounts.filter(account => account.provider === row.provider);
    return sameProvider.length > 1
      ? t('models.allowance.accountNumber', { number: sameProvider.findIndex(account => accountKey(account) === accountKey(row)) + 1 })
      : undefined;
  };
  const accountName = (row: ModelAllowance) => {
    const number = accountNumber(row);
    return (PROVIDER_NAMES[row.provider] ?? row.provider) + (number ? ` · ${number}` : '');
  };
  const relativeTime = (value: string) => {
    const minutes = Math.round((Date.parse(value) - now) / 60_000);
    if (!Number.isFinite(minutes)) return t('models.allowance.unknown');
    const unit = Math.abs(minutes) >= 1440 ? 'day' : Math.abs(minutes) >= 60 ? 'hour' : 'minute';
    const count = unit === 'day' ? Math.round(minutes / 1440) : unit === 'hour' ? Math.round(minutes / 60) : minutes;
    return new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(count, unit);
  };
  const lengthOf = (label: string) => {
    const minutes = /(?:^|·\s*)(\d+) minutes$/.exec(label)?.[1];
    if (!minutes) return label;
    const duration = Number(minutes);
    const prefix = label.includes('·') ? label.slice(0, label.lastIndexOf('·')).trim() + ' · ' : '';
    const days = duration % 1440 === 0;
    return prefix + formatNumber(days ? duration / 1440 : duration / 60) + ' ' + t(days ? 'models.allowance.days' : 'models.allowance.hours');
  };
  const windowName = ({ label, modelFamily }: AllowanceWindow) => lengthOf(label)
    + (modelFamily && !label.toLowerCase().includes(modelFamily.toLowerCase()) ? ` (${modelFamily})` : '');
  /** How old the number is, once it counts as old. */
  const outdatedSince = (row: ModelAllowance) => row.status === 'stale' && row.observedAt
    ? t('models.allowance.lastChecked', { time: relativeTime(row.observedAt) }) : null;
  /** Why there is no number. */
  const stateOf = (row: ModelAllowance) => row.reason === 'unsupported' ? t('models.allowance.notReadable')
    : row.reason === 'rate-limited' ? t('models.allowance.rateLimited')
    : row.reason === 'usage-permission' ? t('models.allowance.usagePermission')
    : row.refreshFailed && !tightestLimit(row) ? t('models.allowance.checkFailed')
    : t(row.status === 'stale' ? 'models.allowance.stale' : 'models.allowance.unknown');
  return { accountKey, accountNumber, accountName, relativeTime, windowName, outdatedSince, stateOf };
}

const DAY_MS = 86_400_000;

/** When a limit is full again, as near as a person thinks of it: a time today, a weekday within the week, or a date. */
export function useNearTime() {
  const { formatDate } = useI18n();
  return (at: string, now: number, withTime = false): { unit: 'Time' | 'Day'; text: string } => {
    const away = Date.parse(at) - now;
    if (away < DAY_MS) return { unit: 'Time', text: formatDate(at, { timeStyle: 'short' }) };
    return { unit: 'Day', text: formatDate(at, {
      ...(away < 6 * DAY_MS ? { weekday: 'long' } : { day: 'numeric', month: 'long' }), ...(withTime ? { hour: 'numeric', minute: '2-digit' } : {}),
    }) };
  };
}
