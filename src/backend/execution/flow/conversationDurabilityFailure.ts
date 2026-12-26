import { isStorageError } from '@/utils/durableSave';
import { isConversationSequenceSafetyError, type ConversationSequenceSafetyError } from './conversationLogSequence';
import { isConversationPublicationError, type ConversationPublicationError } from './conversationPublicationError';

/** The history of a chat could not be written in a way that is sure to be right. What waits for the disk is not lost. */
export type ConversationDurabilityFailure = ConversationSequenceSafetyError | ConversationPublicationError;

export const isConversationDurabilityFailure = (error: unknown): error is ConversationDurabilityFailure =>
  (isConversationSequenceSafetyError(error) || isConversationPublicationError(error)) && !isStorageError(error);
