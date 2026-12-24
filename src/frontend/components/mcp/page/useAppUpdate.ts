import { useEffect } from 'react';
import { useLoaded } from '@/frontend/chat/setup/useLoaded';
import {
  checkServerUpdates, fetchUpdateCommitsPreview, invalidateUpdateCache, pullServerUpdate,
} from '@/frontend/components/mcp/MCPServerManager/utils/serverUpdates';
import { runRepositoryCommand } from '@/frontend/services/mcp/repository';
import type { AppConfig } from './appFacts';
import type { AppJob, AppsStore, JobTools } from './appsStore';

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

async function prepare(app: AppConfig, folder: string, { signal, report, write }: JobTools) {
  for (const [step, command] of [['install', app._installCommand?.trim()], ['build', app._buildCommand?.trim()]] as const) {
    if (!command) continue;
    report({ step });
    const result = await runRepositoryCommand(step, { folder, command, onOutput: write, signal });
    if (!result.success) throw new Error(result.output);
  }
}

export type UpdatingStore = Pick<AppsStore, 'run' | 'stopJob'>;

/** Looks for a newer version, and installs, builds and updates a downloaded app. */
export function useAppUpdate(app: AppConfig, job: AppJob | undefined, store: UpdatingStore) {
  const folder = downloadedFolder(app);
  const found = useLoaded(findUpdate, folder);
  const { readAgain } = found;
  const lookAgain = () => {
    if (folder) invalidateUpdateCache(folder);
    readAgain();
  };
  const isDone = job?.isDone === true;
  useEffect(() => { if (isDone) readAgain(); }, [isDone, readAgain]);
  const installAndBuild = () => {
    if (folder) void store.run(app.name, 'install', tools => prepare(app, folder, tools));
  };
  const update = () => {
    if (!folder) return;
    void store.run(app.name, 'update', async tools => {
      tools.report({ step: 'download' });
      const pulled = await pullServerUpdate(folder);
      if (!pulled.success) throw new Error(pulled.error);
      tools.report({ keptAs: pulled.keptAs });
      invalidateUpdateCache(folder);
      await prepare(app, folder, tools);
    });
  };
  return { folder, found, job, installAndBuild, update, lookAgain, stop: () => store.stopJob(app.name) };
}
