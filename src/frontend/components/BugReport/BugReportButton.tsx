"use client";

import { useEffect, useState } from 'react';
import { Alert, MenuItem, Stack, Typography } from '@mui/material';
import { Field, Fold, MainButton, QuietButton, SecondButton, Sheet, SheetFooter } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n';
import { bugReportService } from '@/frontend/services/bugReport';
import { modelService } from '@/frontend/services/model';
import { collectBugReportContext } from '@/frontend/utils/bugReportContext';
import { openGitHubNewIssue } from '@/frontend/utils/openGitHubIssue';
import { formatContextBlock, type BugReportLabel, type SafeBugContext } from '@/shared/types/bugReport';
import type { Model } from '@/shared/types/model';
import { createLogger } from '@/utils/logger';
import { distinctModelNames } from '@/utils/shared/distinctNames';

const log = createLogger('frontend/components/BugReport/BugReportButton');

const NAME_LENGTH = 80;

/** GitHub asks for a name: the first line, cut between two words. */
function nameOf(words: string): string {
  const [line] = words.trim().split('\n');
  return line.length <= NAME_LENGTH ? line : `${line.slice(0, NAME_LENGTH).replace(/\s+\S*$/, '')}…`;
}

interface Notice {
  severity: 'warning' | 'error' | 'success';
  message: TranslationKey;
}

function ReportForm() {
  const { t, formatDayAndTime } = useI18n();
  const [words, setWords] = useState('');
  const [suggested, setSuggested] = useState<{ title: string; labels: BugReportLabel[] }>();
  const [context, setContext] = useState<SafeBugContext>();
  const [models, setModels] = useState<Model[]>([]);
  const [modelId, setModelId] = useState('');
  const [isImproving, setIsImproving] = useState(false);
  const [notice, setNotice] = useState<Notice>();
  const isEmpty = !words.trim();

  useEffect(() => {
    collectBugReportContext().then(setContext, cause => log.warn('Failed to collect bug-report context', cause));
    modelService.loadModels().then((list) => {
      setModels(list);
      setModelId(list[0]?.id ?? '');
    }, cause => log.warn('Failed to load models for bug-report enhancement', cause));
  }, []);

  const improve = async () => {
    if (!context) return;
    setIsImproving(true);
    setNotice(undefined);
    try {
      const { title, body, labels, enhanced } = await bugReportService.enhance({ modelId, title: suggested?.title ?? nameOf(words), description: words, context });
      if (enhanced) {
        setWords(body);
        setSuggested({ title, labels });
      }
      setNotice(enhanced ? { severity: 'success', message: 'bugReport.applied' } : { severity: 'warning', message: 'bugReport.unavailable' });
    } catch (cause) {
      log.error('Bug-report enhancement failed', cause);
      setNotice({ severity: 'error', message: 'bugReport.enhanceFailed' });
    } finally {
      setIsImproving(false);
    }
  };

  const openOnGitHub = () => {
    if (isEmpty) return;
    openGitHubNewIssue({
      title: suggested?.title || nameOf(words),
      body: [words.trim(), context && formatContextBlock(context)].filter(Boolean).join('\n\n'),
      labels: suggested?.labels.length ? suggested.labels : ['bug'],
    });
  };

  return (
    <Stack spacing={2}>
      {notice && <Alert severity={notice.severity}>{t(notice.message)}</Alert>}
      <Field
        autoFocus
        multiline
        minRows={6}
        label={t('bugReport.what')}
        help={t('bugReport.whereItGoes')}
        value={words}
        onChange={({ target }) => setWords(target.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey)) return;
          event.preventDefault();
          event.stopPropagation();
          openOnGitHub();
        }}
      />
      <div>
        {context && (
          <Fold title={t('bugReport.adds')}>
            <Stack spacing={0.5}>
              <Typography>{`FLUJO ${context.appVersion} (${context.installMode})`}</Typography>
              <Typography>{context.os}</Typography>
              <Typography>{context.browser}</Typography>
              {context.pageUrl !== 'unknown' && <Typography sx={{ overflowWrap: 'anywhere' }}>{context.pageUrl}</Typography>}
              <Typography>{formatDayAndTime(context.timestamp)}</Typography>
              <Typography color="textSecondary">{t('bugReport.neverAdds')}</Typography>
            </Stack>
          </Fold>
        )}
        {models.length > 0 && (
          <Fold title={t('bugReport.enhanceTitle')}>
            <Stack spacing={1.5} sx={{ alignItems: 'flex-start' }}>
              <Field select label={t('common.model')} value={modelId} onChange={({ target }) => setModelId(target.value)} size="small">
                {[...distinctModelNames(models)].map(([id, name]) => <MenuItem key={id} value={id}>{name}</MenuItem>)}
              </Field>
              <SecondButton onClick={() => void improve()} disabled={isImproving || isEmpty || !context}>
                {t(isImproving ? 'bugReport.enhancing' : 'bugReport.enhance')}
              </SecondButton>
            </Stack>
          </Fold>
        )}
      </div>
      <SheetFooter>
        <MainButton onClick={openOnGitHub} disabled={isEmpty}>{t('feedback.openGitHub')}</MainButton>
      </SheetFooter>
    </Stack>
  );
}

/** One field for what went wrong. The report opens on GitHub, where the person sends it. */
export default function BugReportButton() {
  const { t } = useI18n();
  const [isOpen, setIsOpen] = useState(false);
  return (
    <>
      <QuietButton onClick={() => setIsOpen(true)}>{t('bugReport.action')}</QuietButton>
      <Sheet open={isOpen} title={t('bugReport.title')} onClose={() => setIsOpen(false)}><ReportForm /></Sheet>
    </>
  );
}
