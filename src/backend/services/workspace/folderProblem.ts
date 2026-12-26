import { folderProblemTexts as texts, type FolderProblem } from '@/shared/folderProblemTexts';
import { storageProblem } from '@/utils/durableSave';
import { getDataDir } from '@/utils/paths';
import { languageOfComputer } from '../../../../bin/terminal-texts.mjs';

export function folderProblem(error: unknown): FolderProblem {
  const kind = storageProblem(error);
  return {
    kind: kind === 'full' || kind === 'permission' ? kind : 'other',
    folder: getDataDir(),
    reason: error instanceof Error ? error.message : String(error),
  };
}

let told: string | undefined;

/** In the terminal, once for each reason: FLUJO goes on trying quietly. */
export function tellFolderProblem(error: unknown): void {
  const { kind, folder, reason } = folderProblem(error);
  if (reason === told) return;
  told = reason;
  const language = languageOfComputer();
  console.error(['', texts[`folders.${kind}`][language].replace('{folder}', folder), reason, texts['folders.goesOn'][language], ''].join('\n'));
}
