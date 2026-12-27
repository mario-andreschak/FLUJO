import { useEffect } from 'react';
import { Autocomplete, Stack, Typography } from '@mui/material';
import { Field } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { serverNow } from '@/frontend/services/serverClock';
import { allTimeZones, learnTimeZones, timeZoneName, timeZonesFor } from '@/frontend/utils/timeZones';

/** Finds a time zone by its city, its country or its short name, and says how late it is there. */
export default function TimeZoneField({ value, onChange }: { value?: string; onChange: (zone?: string) => void }) {
  const { t, locale, formatDate } = useI18n();
  useEffect(() => learnTimeZones(allTimeZones(), locale), [locale]);
  return (
    <Autocomplete
      options={allTimeZones()}
      value={value ?? null}
      onChange={(_event, zone) => onChange(zone ?? undefined)}
      getOptionLabel={zone => timeZoneName(zone, locale)}
      filterOptions={(zones, { inputValue }) => timeZonesFor(inputValue, zones, locale)}
      renderOption={({ key, ...props }, zone) => (
        <Stack component="li" key={key} direction="row" {...props} sx={{ gap: 2 }}>
          <span style={{ flex: 1 }}>{timeZoneName(zone, locale)}</span>
          <Typography component="span" variant="body2" color="textSecondary">{formatDate(serverNow(), { timeStyle: 'short', timeZone: zone })}</Typography>
        </Stack>
      )}
      renderInput={params => <Field {...params} label={t('automations.start.zone')} help={t('automations.start.zoneHelp')} />}
    />
  );
}
