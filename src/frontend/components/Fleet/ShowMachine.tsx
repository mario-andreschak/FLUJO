import { MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { FleetErrorCode } from '@/shared/types/fleet';
import { isDisconnected } from './problemWords';

export interface MachineAway { machineId: string; machine?: string; code?: FleetErrorCode }

interface ShowMachineProps {
  away: MachineAway;
  size?: 'small';
  isMain?: boolean;
}

/** The way to the machine something is on. One that is not connected any more can be connected again. */
export default function ShowMachine({ away: { machineId, machine, code }, size, isMain = false }: ShowMachineProps) {
  const { t } = useI18n();
  const Button = isMain ? MainButton : QuietButton;
  if (code && isDisconnected(code)) return <Button size={size} href="/fleet?add=choose">{t('machines.connectAgain')}</Button>;
  return machine
    ? <Button size={size} href={`/fleet?machine=${encodeURIComponent(machineId)}`}>{t('machines.showOne', { machine })}</Button>
    : <Button size={size} href="/fleet">{t('machines.page.title')}</Button>;
}
