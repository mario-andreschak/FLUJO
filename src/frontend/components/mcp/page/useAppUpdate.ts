import { useCallback, useEffect } from 'react';
import { useMay } from '@/frontend/access/rights';
import { useReading } from '@/frontend/hooks/useReading';
import { checkServerUpdates, fetchUpdateCommitsPreview, invalidateUpdateCache } from '@/frontend/components/mcp/MCPServerManager/utils/serverUpdates';
import type { AppConfig } from './appFacts';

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

/** Looks for a newer version of a downloaded app, for who may renew it. */
export function useAppUpdate(app: AppConfig, isInstalling: boolean) {
  const mayRenew = useMay('host');
  const folder = mayRenew ? downloadedFolder(app) : null;
  const found = useReading(folder, findUpdate);
  const { readAgain } = found;
  const lookAgain = useCallback(() => {
    if (folder) invalidateUpdateCache(folder);
    void readAgain();
  }, [folder, readAgain]);
  useEffect(() => isInstalling ? lookAgain : undefined, [isInstalling, lookAgain]);
  return { folder, found, lookAgain };
}
