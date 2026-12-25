'use client';

import { QuietButton } from '@/frontend/components/ui';
import { useOnReturn } from '@/frontend/hooks/useOnReturn';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { folderTrouble, type Folder } from './folders';
import { useSetupServices } from './services';
import { useReading } from '@/frontend/hooks/useReading';

/** Agents cannot work in the folder of this chat: it is gone, or not allowed. */
export function FolderNote({ className, folder: { path, name }, onChoose }: {
  className?: string;
  folder: Folder;
  onChoose: () => void;
}) {
  const { t } = useI18n();
  const { folderState } = useSetupServices();
  const { value, readAgain } = useReading(path, folderState);
  useOnReturn(readAgain);
  const trouble = value && folderTrouble(value);
  return trouble && (
    <p className={className} role="status">
      {t(trouble, { folder: name })}
      <QuietButton onClick={onChoose}>{t('chat.setup.chooseFolder')}</QuietButton>
    </p>
  );
}
