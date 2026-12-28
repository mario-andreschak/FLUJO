import { createDraftStore } from '@/frontend/hooks/useDrafts';
import { MASKED_API_KEY } from '@/shared/types/constants';
import type { ModelChanges } from '@/shared/types/model/changes';
import type { ConnectionDraft } from './connectionDraft';

const { useDrafts: useConnectionDrafts } = createDraftStore<ConnectionDraft>();

export { useConnectionDrafts };

export const hasTypedKey = ({ ApiKey }: ModelChanges): boolean => Boolean(ApiKey?.trim()) && ApiKey !== MASKED_API_KEY;
