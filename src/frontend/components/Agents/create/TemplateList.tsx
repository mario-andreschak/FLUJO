'use client';

import { useState } from 'react';
import { Stack, Typography } from '@mui/material';
import { Failed } from '@/frontend/chat/setup/Failed';
import { useDoing } from '@/frontend/chat/setup/useDoing';
import { CutText, Field, Fold, Found, ItemRow, LongList, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { rolesService } from '@/frontend/services/roles';
import type { PublicRole } from '@/shared/types/enduringAgent';

/** The templates an agent can start from. Deleted ones can be brought back. */
export default function TemplateList({ all, onOpen, onNew, onChanged, onRecentlyDeleted }: {
  all: readonly PublicRole[];
  onOpen: (id: string) => void;
  onNew: () => void;
  onChanged: () => void;
  onRecentlyDeleted: () => void;
}) {
  const { t } = useI18n();
  const [search, setSearch] = useState('');
  const doing = useDoing();
  const wanted = search.trim().toLowerCase();
  const found = all.filter(({ archived, name, prompt }) => !archived && [name, prompt].some(text => text.toLowerCase().includes(wanted)));
  const archived = all.filter(template => template.archived);

  return (
    <Stack spacing={2}>
      <Typography color="textSecondary">{t('agents.templates.about')}</Typography>
      <Field type="search" label={t('agents.templates.search')} value={search} onChange={event => setSearch(event.target.value)} />
      <Found search={search} count={found.length} />
      {found.length === 0 ? (
        <Typography color="textSecondary">{t(wanted ? 'ui.list.nothingFound' : 'agents.templates.none')}</Typography>
      ) : (
        <LongList items={found} itemKey={({ id }) => id} label={t('agents.templates')}>
          {({ id, name, prompt }) => <ItemRow onSelect={() => onOpen(id)} primary={name} secondary={<CutText lines={2} variant="body2">{prompt}</CutText>} />}
        </LongList>
      )}
      <Stack direction="row" spacing={1}>
        <QuietButton changes onClick={onNew}>{t('agents.templates.new')}</QuietButton>
        <QuietButton onClick={onRecentlyDeleted}>{t('trash.recentlyDeleted')}</QuietButton>
      </Stack>
      <Failed reason={doing.failed}>{t('agents.templates.notChanged')}</Failed>
      {archived.length > 0 && (
        <Fold title={t('agents.templates.archived')}>
          <LongList items={archived} itemKey={({ id }) => id}>
            {({ id, name }) => (
              <ItemRow
                primary={name}
                trailing={<QuietButton changes size="small" onClick={() => void doing.run(() => rolesService.restore(id), onChanged)}>{t('ui.bringBack')}</QuietButton>}
              />
            )}
          </LongList>
        </Fold>
      )}
    </Stack>
  );
}
