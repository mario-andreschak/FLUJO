'use client';

import { Typography } from '@mui/material';
import { ChoiceCards, Section } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { FleetMachineSize, FleetMachineStorage } from '@/shared/types/fleet';

/** Where a RunPod machine keeps its data. Without a GPU there is nothing to choose. */
export default function CloudStorage({ size, hasChoice, value, onChange }: {
  size: FleetMachineSize | null;
  hasChoice: boolean;
  value: FleetMachineStorage;
  onChange: (storage: FleetMachineStorage) => void;
}) {
  const { t } = useI18n();
  const title = t('fleet.storage.title');
  if (!hasChoice) {
    return (
      <Section title={title}>
        <Typography>{t('fleet.storage.volume')}</Typography>
        <Typography variant="body2" color="textSecondary">{t('fleet.storage.volumeHelp')}</Typography>
      </Section>
    );
  }
  return (
    <Section title={title}>
      <ChoiceCards<FleetMachineStorage>
        isLabelHidden
        label={title}
        value={value}
        onChange={onChange}
        options={[
          { value: 'network-volume', label: t('fleet.storage.volume'), about: t('fleet.storage.volumeHelp') },
          { value: 'machine-disk', disabled: !size?.gpu, label: t('fleet.storage.disk'), about: size?.gpu ? t('fleet.storage.diskHelp') : [t('fleet.storage.diskHelp'), t('fleet.storage.diskNeedsGpu')] },
        ]}
      />
    </Section>
  );
}
