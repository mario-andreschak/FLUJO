'use client';

import { useEffect, useState } from 'react';
import { Alert, Stack } from '@mui/material';
import { MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useResetOnChange } from '@/frontend/hooks/useResetOnChange';
import type { AppConfig } from './appFacts';
import type { AppChanges, AppProblem } from './appsStore';
import ConnectionFields from './ConnectionFields';
import { connectionChanges, connectionDraftOf, keysToEnterAgain, problemsOf } from './connectionDraft';
import SaveFailed from './SaveFailed';
import { useAppDrafts } from './useAppDrafts';

/** Changes how a saved app is reached. Its fields only work together, so they are saved together. */
export default function ConnectionForm({ app, needsClient, onSave }: {
  app: AppConfig;
  needsClient: boolean;
  /** Resolves to what went wrong, or to nothing. */
  onSave: (changes: AppChanges) => Promise<AppProblem | undefined>;
}) {
  const { t } = useI18n();
  const saved = connectionDraftOf(app);
  const drafts = useAppDrafts();
  const [draft, setDraft] = useState(drafts.get(app.name, 'connection') ?? saved);
  const [isAsked, setIsAsked] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [problem, setProblem] = useState<AppProblem>();
  const startOver = () => { setDraft(saved); setIsAsked(false); setProblem(undefined); };
  useResetOnChange(JSON.stringify(saved), startOver);
  const isChanged = JSON.stringify(draft) !== JSON.stringify(saved);
  useEffect(() => drafts.set(app.name, { connection: isChanged ? draft : undefined }), [drafts, app.name, draft, isChanged]);

  const save = async () => {
    setIsAsked(true);
    if (problemsOf(draft).length) return;
    setIsSaving(true);
    setProblem(await onSave(connectionChanges(app, draft)));
    setIsSaving(false);
  };

  return (
    <Stack component="form" noValidate spacing={2} onSubmit={event => { event.preventDefault(); void save(); }}>
      <ConnectionFields
        draft={draft}
        problems={isAsked ? problemsOf(draft) : []}
        needsClient={needsClient}
        again={keysToEnterAgain(app, draft)}
        onChange={changes => setDraft(current => ({ ...current, ...changes }))}
      />
      {needsClient && <Alert severity="info">{t('apps.client.needed')}</Alert>}
      <SaveFailed problem={problem} />
      {isChanged && (
        <Stack direction="row" spacing={1}>
          <MainButton type="submit" loading={isSaving}>{t('apps.saveAndRestart')}</MainButton>
          <QuietButton onClick={startOver}>{t('common.cancel')}</QuietButton>
        </Stack>
      )}
    </Stack>
  );
}
