'use client';

import { Stack, Typography } from '@mui/material';
import { FolderChooser } from '@/frontend/chat/setup/FolderChooser';
import { isSamePath } from '@/frontend/chat/setup/folders';
import { LevelChooser } from '@/frontend/chat/setup/LevelChooser';
import { folderName, type ProjectInfo } from '@/frontend/chat/setup/projects';
import { useSetupServices } from '@/frontend/chat/setup/services';
import { useOwnFolder } from '@/frontend/chat/setup/useSetup';
import { Fold } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useReading } from '@/frontend/hooks/useReading';
import { POLICY_OF_LEVEL } from '@/shared/types/plannedExecution';
import type { AutomationDraft } from './automationDraft';

/** The same three choices as in a chat. One that ends when it would have to ask has none of them. */
const LEVELS = { auto: 'never', matters: 'matters', pause: 'ask', fail: undefined } as const;

const nameOfFolder = (path: string, projects: readonly ProjectInfo[] = []) =>
  projects.find(project => isSamePath(project.path, path))?.name ?? folderName(path);

/** Where it works and when it asks, as under the message box of a chat. */
export default function WherePart({ draft: { workFolder, approvalPolicy, modelId, given }, worker, onChange, onBusy }: {
  draft: AutomationDraft;
  /** The name of who does it. */
  worker: string | undefined;
  onChange: (changes: Partial<AutomationDraft>) => void;
  /** Git makes the folder, so there is something to wait for. */
  onBusy: (isBusy: boolean) => void;
}) {
  const { t } = useI18n();
  const { projects } = useSetupServices();
  const { value: known } = useReading('folders', projects, ['projects']);
  const folder = workFolder ? { path: workFolder, name: nameOfFolder(workFolder, known) } : undefined;
  const level = LEVELS[approvalPolicy];
  const { change, ...inHand } = useOwnFolder(async ({ folder: next }) => {
    onChange({ workFolder: next?.path ?? null });
    return true;
  }, onBusy);
  return (
    <Stack spacing={0.5}>
      <Fold title={t('automations.form.choice', { what: t('chat.setup.folder'), chosen: inHand.folderWork?.isBusy ? t('chat.setup.folderComes') : folder?.name ?? t('chat.setup.noFolder') })}>
        <FolderChooser
          folder={folder}
          inHand={inHand}
          works={modelId && worker ? { answerer: { kind: 'ai', id: modelId, name: worker }, apps: given?.apps ?? [] } : undefined}
          onChange={next => void change({ folder: next })}
        />
      </Fold>
      <Fold title={level ? t('automations.form.choice', { what: t('chat.box.level'), chosen: t(`chat.box.level.${level}`) }) : t('chat.box.level')} defaultOpen={!level}>
        {!level && <Typography variant="body2" sx={{ mb: 1 }}>{t('automations.form.endsWhenAsking')}</Typography>}
        <LevelChooser setup={{ level }} onChange={next => onChange({ approvalPolicy: POLICY_OF_LEVEL[next] })} />
      </Fold>
    </Stack>
  );
}
