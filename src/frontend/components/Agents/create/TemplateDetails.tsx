'use client';

import { useState } from 'react';
import { Box, Stack, Typography } from '@mui/material';
import { Failed } from '@/frontend/chat/setup/Failed';
import { useDoing } from '@/frontend/chat/setup/useDoing';
import { Loaded } from '@/frontend/components/shared/Loaded';
import { useReading } from '@/frontend/hooks/useReading';
import { CutText, Fold, ItemRow, LongList, MainButton, MoreMenu, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { rolesService } from '@/frontend/services/roles';
import { localizeRoleBehavior } from '@/frontend/utils/roleBehaviorLabels';
import type { PublicRole } from '@/shared/types/enduringAgent';

const readImpact = (id: string) => rolesService.impact(id);
const readVersions = (id: string) => rolesService.versions(id).then(({ versions }) => versions);

/** What one template says, and what can be made from it. */
export default function TemplateDetails({ template, appName, onUse, onUseWithMemory, onEdit, onCopied, onDelete, onChanged }: {
  template: PublicRole;
  appName: (server: string) => string;
  /** Makes an agent with these instructions. */
  onUse: () => Promise<void>;
  onUseWithMemory: () => void;
  onEdit: () => void;
  onCopied: (id: string) => void;
  onDelete: () => Promise<void>;
  onChanged: () => void;
}) {
  const { t, tp, formatList } = useI18n();
  const using = useDoing();
  const doing = useDoing();
  const [showsVersions, setShowsVersions] = useState(false);
  const impact = useReading(template.id, readImpact);
  const versions = useReading(showsVersions ? template.id : null, readVersions);
  const users = impact.value?.personaCount ?? 0;

  return (
    <Stack spacing={2.5}>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
        <MainButton loading={using.isBusy} onClick={() => void using.run(onUse)}>{t('agents.templates.use')}</MainButton>
        <QuietButton changes onClick={onUseWithMemory}>{t('agents.templates.useWithMemory')}</QuietButton>
        <MoreMenu
          label={t('ui.list.moreFor', { name: template.name })}
          items={[
            { key: 'edit', label: t('agents.edit'), onSelect: onEdit },
            { key: 'copy', label: t('ui.list.duplicate'), onSelect: () => void doing.run(() => rolesService.duplicate(template.id), copy => { onChanged(); onCopied(copy.id); }) },
            { key: 'delete', label: t('ui.list.delete'), onSelect: () => void doing.run(onDelete) },
          ]}
        />
      </Box>
      <Failed reason={using.failed}>{t('agents.new.notMade')}</Failed>
      <Failed reason={doing.failed}>{t('agents.templates.notChanged')}</Failed>
      <Typography sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{template.prompt}</Typography>
      {template.suggestedApps.length > 0 && <Typography variant="body2" color="textSecondary">{t('agents.memory.apps', { apps: formatList(template.suggestedApps.map(app => appName(app.mcpServerName))) })}</Typography>}
      {users > 0 && <Typography variant="body2" color="textSecondary">{tp('agents.templates.usedBy', users)}</Typography>}
      {template.behaviors.length > 0 && (
        <Fold title={t('agents.templates.abilities')}>
          {template.behaviors.map(behavior => localizeRoleBehavior(behavior, t)).map(({ key, name, description }) => <ItemRow key={key} primary={name} secondary={description} />)}
        </Fold>
      )}
      <Fold title={t('agentEdit.tab.versions')} open={showsVersions} onToggle={setShowsVersions}>
        <Loaded from={versions} failed={t('agents.templates.notRead')}>
          {list => (
            <LongList items={list} itemKey={({ id }) => id}>
              {({ id, version, prompt, current }) => (
                <ItemRow
                  primary={t('agents.templates.version', { version })}
                  secondary={<CutText lines={3} variant="body2">{prompt}</CutText>}
                  trailing={current ? <Typography variant="body2" color="textSecondary">{t('agents.templates.now')}</Typography> : (
                    <QuietButton changes size="small" onClick={() => void doing.run(
                      () => rolesService.rollback(template.id, { sourceVersionId: id }),
                      () => { onChanged(); void versions.readAgain(); },
                    )}>{t('agentEdit.versions.use')}</QuietButton>
                  )}
                />
              )}
            </LongList>
          )}
        </Loaded>
      </Fold>
    </Stack>
  );
}
