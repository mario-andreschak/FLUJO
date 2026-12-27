'use client';

import { Suspense, useEffect, useMemo, useState } from 'react';
import { Box, Link, Stack, Typography } from '@mui/material';
import Spinner from '@/frontend/components/shared/Spinner';
import { Fold, LongList, QuietButton, Reason } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { lazyOptional } from '@/frontend/lazy';
import { reasonOf } from '@/frontend/utils/request';
import { saveAsFile } from '@/frontend/utils/saveAsFile';
import { classifyAttachment } from '@/shared/chatAttachments/formats';
import type { UltrateamHandIn, UltrateamHandInFile } from '@/shared/types/ultrateam';
import { readTask, type TeamPlace } from './api';

const RichText = lazyOptional(() => import('@/frontend/components/ui/RichText').then((texts) => texts.RichText), { name: 'HandInText' });
const isMarkdown = (path: string) => /\.(md|markdown)$/i.test(path);

function Words({ children }: { children: string }) {
  return <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{children}</Typography>;
}

function Formatted({ children }: { children: string }) {
  return <Suspense fallback={<Words>{children}</Words>}><RichText text={children} /></Suspense>;
}

const PARTS = /[^]{1,60000}(?:\n|$)|[^]{1,60000}/gu;
const fileName = (path: string) => path.split('/').at(-1)!;

/** A long text comes part by part as the person reads down, so one of many megabytes opens as fast as a short one. */
function FileText({ path, text }: { path: string; text: string }) {
  const { t } = useI18n();
  const parts = useMemo(() => (text.match(PARTS) ?? []).map((words, index) => ({ id: String(index), words })), [text]);
  if (parts.length < 2) return isMarkdown(path) ? <Formatted>{text}</Formatted> : <Words>{text}</Words>;
  return (
    <>
      <QuietButton size="small" sx={{ ml: -1.25 }} onClick={() => saveAsFile(new Blob([text]), fileName(path))}>{t('ui.picture.download')}</QuietButton>
      <LongList main first={1} items={parts} itemKey={({ id }) => id}>{({ words }) => <Words>{words}</Words>}</LongList>
    </>
  );
}

interface OfTask {
  teamId: string;
  taskId: string;
  place: TeamPlace;
}

/** What was handed in, or only one file of it, whole. */
function useHandIn({ teamId, taskId, place }: OfTask, file?: string) {
  const [read, setRead] = useState<{ handIn?: UltrateamHandIn; problem?: string }>();
  useEffect(() => {
    let isCurrent = true;
    readTask(teamId, taskId, place, file).then(
      (task) => { if (isCurrent) setRead({ handIn: task?.handIn }); },
      (error) => { if (isCurrent) setRead({ problem: reasonOf(error) }); },
    );
    return () => { isCurrent = false; };
  }, [teamId, taskId, place, file]);
  return read;
}

function Shown({ file: { path, text, base64 } }: { file: UltrateamHandInFile }) {
  const { t } = useI18n();
  if (text !== undefined) return <FileText path={path} text={text} />;
  if (base64 === undefined) return <Typography variant="body2" color="textSecondary">{t('ultrateam.task.handInOnlyName', { file: path })}</Typography>;
  const { mimeType } = classifyAttachment(path);
  const address = `data:${mimeType};base64,${base64}`;
  return (
    <Stack spacing={0.5} sx={{ alignItems: 'flex-start' }}>
      {mimeType.startsWith('image/') && <Box component="img" src={address} alt={path} sx={{ maxWidth: '100%' }} />}
      <Link href={address} download={fileName(path)}>{t('ui.picture.download')}</Link>
    </Stack>
  );
}

/** A file whose text did not come along. An older FLUJO on another machine still only names it. */
function ReadWhenOpened({ path, ...task }: OfTask & { path: string }) {
  const read = useHandIn(task, path);
  if (!read) return <Spinner />;
  if (read.problem) return <Typography component="div" variant="body2" color="error"><Reason>{read.problem}</Reason></Typography>;
  return <Shown file={read.handIn?.files.find((file) => file.path === path) ?? { path }} />;
}

/** What a member handed in for a task, also when the team was stopped. It is read when the person opens the task. */
export function HandIn(task: OfTask) {
  const { t } = useI18n();
  const read = useHandIn(task);
  if (read && !read.handIn && !read.problem) return null;
  return (
    <div>
      <Typography component="h4" variant="body2" sx={{ fontWeight: 570 }}>{t('ultrateam.task.handIn')}</Typography>
      {!read && <Spinner />}
      {read?.problem && <Typography component="div" variant="body2" color="error"><Reason>{read.problem}</Reason></Typography>}
      {read?.handIn && (
        <Stack spacing={0.5}>
          {read.handIn.summary && <Formatted>{read.handIn.summary}</Formatted>}
          {read.handIn.files.map((file) => (
            <Fold key={file.path} title={file.path} defaultOpen={read.handIn!.files.length === 1}>
              {file.text === undefined ? <ReadWhenOpened {...task} path={file.path} /> : <Shown file={file} />}
            </Fold>
          ))}
        </Stack>
      )}
    </div>
  );
}
