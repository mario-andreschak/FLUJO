import { refusal } from '@/shared/refusal';

export const appOff = (name: string) => refusal('app-off', `Server '${name}' is disabled. Enable it on the MCP page to use it.`, { name });
export const appGone = (name: string) => refusal('app-gone', `Server ${name} not found`);
