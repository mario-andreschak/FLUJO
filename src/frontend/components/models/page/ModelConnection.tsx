'use client';

import { Stack, Typography } from '@mui/material';
import AllowanceBar from '@/frontend/components/shared/AllowanceBar';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { isA2AModel, runsElsewhere } from '@/shared/a2aModels';
import type { Model } from '@/shared/types/model';
import type { ModelChanges } from '@/shared/types/model/changes';
import { connectionOf } from '@/shared/types/model/connection';
import type { KeyAnswer } from '@/shared/types/model/keyCheck';
import { isOwnerCredentialBoundModel } from '@/shared/types/model/model';
import type { ConnectionDraft } from './connectionDraft';
import ConnectionForm from './ConnectionForm';

export interface ModelConnectionProps {
  model: Model;
  /** The connection as typed and not saved yet. */
  draft?: ConnectionDraft;
  onDraft: (draft: ConnectionDraft | undefined) => void;
  /** Resolves to what went wrong, or to nothing. */
  onSaveConnection: (changes: ModelChanges) => Promise<string | undefined>;
  keyAnswer?: KeyAnswer | 'asking';
}

/** Where an AI is reached and with which key, or why nobody chooses that here. */
export default function ModelConnection({ model, draft, onDraft, onSaveConnection, keyAnswer }: ModelConnectionProps) {
  const { t } = useI18n();
  const isElsewhere = runsElsewhere(model);
  const isBound = isOwnerCredentialBoundModel(model);
  return (
    <Stack spacing={3}>
      {isElsewhere && <Typography color="textSecondary">{t(isA2AModel(model) ? 'models.outside.modalInfo' : 'models.fleet.modalInfo')}</Typography>}
      {isBound && <Typography color="textSecondary">{t('aiModels.ownerBound')}</Typography>}
      {!isElsewhere && !isBound && <ConnectionForm model={model} draft={draft} onDraft={onDraft} onSave={onSaveConnection} keyAnswer={keyAnswer} />}
      {connectionOf(model).kind === 'plan' && <AllowanceBar modelIds={[model.id]} />}
    </Stack>
  );
}
