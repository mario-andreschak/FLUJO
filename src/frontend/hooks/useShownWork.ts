import { useUiPreference } from './useUiPreference';

/** What a chat shows of the work between a message and its answer. */
export type ShownWork = 'answer' | 'normal' | 'everything';

export const useShownWork = () => useUiPreference<ShownWork>('flujo-ui:chat:shown-work', 'normal');
