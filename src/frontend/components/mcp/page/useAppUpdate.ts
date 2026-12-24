import { useCallback, useState } from 'react';
import { useLoaded } from '@/frontend/chat/setup/useLoaded';
import {
  checkServerUpdates, fetchUpdateCommitsPreview, invalidateUpdateCache, pullServerUpdate,
} from '@/frontend/components/mcp/MCPServerManager/utils/serverUpdates';
import { useCancelableWork } from '@/frontend/hooks/useCancelableWork';
import { runRepositoryCommand } from '@/frontend/services/mcp/repository';
import type { AppConfig } from './appFacts';

export type UpdateStep = 'download' | 'install' | 'build' | 'start';

async function findUpdate(folder: string) {
  const info = (await checkServerUpdates([folder]))[folder];
  if (!info) return null;
  const { remoteUrl, localSha, remoteSha } = info;
  const news = info.updateAvailable && remoteUrl && localSha && remoteSha
    ? await fetchUpdateCommitsPreview(remoteUrl, localSha, remoteSha)
    : null;
  return { ...info, news: news?.commits.map(({ message }) => message).filter(Boolean) ?? [] };
}

/** The folder of an app FLUJO downloaded, which can have a newer version. */
const downloadedFolder = (app: AppConfig) => app.transport === 'stdio' && app.source?.type !== 'mcpb' && app.rootPath ? app.rootPath : null;

/** Looks for a newer version, and installs, builds and updates a downloaded app. */
export function useAppUpdate(app: AppConfig, onSwitch: (isOn: boolean) => Promise<unknown>) {
  const folder = downloadedFolder(app);
  const found = useLoaded(findUpdate, folder);
  const work = useCancelableWork();
  const [step, setStep] = useState<UpdateStep>();
  const [job, setJob] = useState<'update' | 'install'>();
  const [output, setOutput] = useState('');
  const [failed, setFailed] = useState<string>();
  const [keptAs, setKeptAs] = useState<string>();
  const [isDone, setIsDone] = useState(false);
  const onOutput = useCallback((chunk: string) => setOutput(before => before + chunk), []);

  const doing = async (kind: 'update' | 'install', steps: (signal: AbortSignal) => Promise<void>) => {
    const signal = work.begin();
    setJob(kind);
    setOutput('');
    setFailed(undefined);
    setKeptAs(undefined);
    setIsDone(false);
    try {
      await whileOff(() => steps(signal));
      setIsDone(true);
    } catch (error) {
      if (!signal.aborted) setFailed(error instanceof Error ? error.message : String(error));
    }
    setStep(undefined);
  };
  const command = async (kind: 'install' | 'build', signal: AbortSignal) => {
    const text = (kind === 'install' ? app._installCommand : app._buildCommand)?.trim();
    if (!text || !folder) return;
    setStep(kind);
    const result = await runRepositoryCommand(kind, { folder, command: text, onOutput, signal });
    if (!result.success) throw new Error(result.output);
  };
  /** A program that runs can keep its files from being replaced, so it stops meanwhile. It is on again however this ends. */
  const whileOff = async (steps: () => Promise<void>) => {
    if (app.disabled) return steps();
    await onSwitch(false);
    try {
      await steps();
    } finally {
      setStep('start');
      await onSwitch(true);
    }
  };

  const installAndBuild = () => void doing('install', async signal => {
    await command('install', signal);
    await command('build', signal);
  });
  const update = () => {
    if (!folder) return;
    void doing('update', async signal => {
      setStep('download');
      const pulled = await pullServerUpdate(folder);
      if (!pulled.success) throw new Error(pulled.error);
      setKeptAs(pulled.keptAs);
      await command('install', signal);
      await command('build', signal);
    }).then(lookAgain);
  };
  const lookAgain = () => {
    if (folder) invalidateUpdateCache(folder);
    found.readAgain();
  };

  return { folder, found, step, job, output, failed, keptAs, isDone, installAndBuild, update, lookAgain, stop: work.cancel };
}
