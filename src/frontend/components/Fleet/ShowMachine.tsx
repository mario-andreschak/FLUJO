import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { AppAway } from '@/shared/types/mcp/missingApp';

/** The way to the machine an app is on. One that is not connected any more is missing in the list of all. */
export default function ShowMachine({ away: { machineId, machine } }: { away: AppAway }) {
  const { t } = useI18n();
  return machine
    ? <QuietButton size="small" href={`/fleet?machine=${encodeURIComponent(machineId)}`}>{t('machines.showOne', { machine })}</QuietButton>
    : <QuietButton size="small" href="/fleet">{t('machines.page.title')}</QuietButton>;
}
