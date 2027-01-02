import { useSharedUiPreference } from './useUiPreference';

/** What a chat shows of the work between a message and its answer. */
export type ShownWork = 'answer' | 'normal' | 'everything';

export const useShownWork = () => useSharedUiPreference<ShownWork>('flujo-ui:chat:shown-work', 'normal');
