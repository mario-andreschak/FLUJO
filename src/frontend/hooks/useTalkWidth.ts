import { useSharedUiPreference } from './useUiPreference';

/** How much of the window the talk and the message box use. */
export type TalkWidth = 'normal' | 'wide' | 'full';

export const useTalkWidth = () => useSharedUiPreference<TalkWidth>('flujo-ui:chat:width', 'normal');
