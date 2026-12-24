'use client';

import { useState } from 'react';
import { Stack, Typography } from '@mui/material';
import { Failed } from '@/frontend/chat/setup/Failed';
import { useDoing } from '@/frontend/chat/setup/useDoing';
import { CutText, Field, Fold, ItemRow, LongList, MoreMenu, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { rolesService } from '@/frontend/services/roles';
import type { PublicRole } from '@/shared/types/enduringAgent';

/** The templates an agent can start from. Deleted ones can be brought back. */
export default function TemplateList({ all, onOpen, onNew, onChanged }: {
  all: readonly PublicRole[];
  onOpen: (id: string) => void;
  onNew: () => void;
  onChanged: () => void;
}) {
  const { t, tp } = useI18n();
  const [search, setSearch] = useState('');
  const doing = useDoing();
  const wanted = search.trim().toLowerCase();
  const found = all.filter(({ archived, name, prompt }) => !archived && [name, prompt].some(text => text.toLowerCase().includes(wanted)));
  const deleted = all.filter(({ archived }) => archived);

  const deleteForGood = async (template: PublicRole) => {
    const { hardDeleteAllowed, personaCount } = await rolesService.impact(template.id);
    if (!hardDeleteAllowed) throw new Error(tp('agents.templates.usedBy', personaCount));
    await rolesService.remove(template.id, template.currentVersionId);
  };

  return (
    <Stack spacing={2}>
      <Typography color="textSecondary">{t('agents.templates.about')}</Typography>
      <Field type="search" label={t('agents.templates.search')} value={search} onChange={event => setSearch(event.target.value)} />
      {found.length === 0 && <Typography color="textSecondary">{t(wanted ? 'ui.list.nothingFound' : 'agents.templates.none')}</Typography>}
      <LongList items={found} itemKey={({ id }) => id} label={t('agents.templates')}>
        {({ id, name, prompt }) => <ItemRow onSelect={() => onOpen(id)} primary={name} secondary={<CutText lines={2} variant="body2">{prompt}</CutText>} />}
      </LongList>
      <QuietButton onClick={onNew} sx={{ alignSelf: 'flex-start' }}>{t('agents.templates.new')}</QuietButton>
      <Failed reason={doing.failed}>{t('agents.templates.notChanged')}</Failed>
      {deleted.length > 0 && (
        <Fold title={t('trash.recentlyDeleted')}>
          <LongList items={deleted} itemKey={({ id }) => id}>
            {template => (
              <ItemRow
                primary={template.name}
                trailing={(
                  <>
                    <QuietButton size="small" onClick={() => void doing.run(() => rolesService.restore(template.id, { expectedCurrentVersionId: template.currentVersionId }), onChanged)}>{t('ui.bringBack')}</QuietButton>
                    <MoreMenu label={t('ui.list.moreFor', { name: template.name })} items={[{ key: 'gone', label: t('trash.deleteForGood'), onSelect: () => void doing.run(() => deleteForGood(template), onChanged) }]} />
                  </>
                )}
              />
            )}
          </LongList>
        </Fold>
      )}
    </Stack>
  );
}
