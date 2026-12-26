import { mergeMemorySettings } from '@/shared/types/memorySettings';

describe('settings for the notes of agents', () => {
  it('reads over what earlier versions stored', () => {
    const stored = { autoPromoteEnabled: true, semanticRecallEnabled: true, semanticEmbeddingModelId: 'ada', candidateExpiryDays: 3 };
    expect(mergeMemorySettings(stored)).toEqual({ autoPromoteEnabled: true });
    expect(mergeMemorySettings(null)).toEqual({ autoPromoteEnabled: false });
  });
});
