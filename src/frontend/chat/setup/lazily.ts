import { lazyOptional } from '@/frontend/lazy';

const sheets = () => import('./sheets');

export const SetupSheet = lazyOptional(() => sheets().then(sheet => sheet.SetupSheet), { name: 'SetupSheet' });
export const SetupSheetOfChat = lazyOptional(() => sheets().then(sheet => sheet.SetupSheetOfChat), { name: 'SetupSheetOfChat' });
export const ConnectSheet = lazyOptional(() => sheets().then(sheet => sheet.ConnectSheet), { name: 'ConnectSheet' });
