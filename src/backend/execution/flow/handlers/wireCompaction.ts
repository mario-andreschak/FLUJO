// Hands a built request to the model call: resumes a CLI session when it holds the prefix, and records what was shortened.
import type { FlujoChatMessage } from '@/shared/types/chat';
import { toApiMessages } from '../buildNodeContext';
import type { ModelAdapter } from '@/shared/types/model/provider';
import type { ContextCompactionEvent } from '@/shared/types/contextCompaction';
import type { CodexSessionMetadata, ModelInputSnapshot } from '../types';
import {
  cloneModelInputSnapshot,
  markModelInputMessages,
  recordContextCompaction,
} from './modelInputCompaction';
import {
  canResumeAntigravityHistory,
  countLeadingSystemMessages,
  peekAntigravitySessionRecord,
} from '@/backend/services/model/adapters/antigravityAcpSession';
import { canResumeClaudeHistory, sessionKey as claudeSessionKey } from '@/backend/services/model/adapters/claudeSessionStore';
import { canResumeCodexHistory, codexSessionKey } from '@/backend/services/model/adapters/codexSessionStore';

/** A request built from the turn checkpoint, with the record of what it folded or shortened. */
export type WireCompactionResult = {
  wireMessages: FlujoChatMessage[];
  /** Wire messages with any active checkpoint applied but without single-request message clipping. */
  unclippedWireMessages?: FlujoChatMessage[];
  summarizedMessageIds: string[];
  /** Messages sent shortened, their whole content stored. */
  truncatedMessageIds?: string[];
  event: ContextCompactionEvent;
};

export interface CliSessionResumeProbe {
  antigravityMayResume: boolean;
  claudeMayResume: boolean;
  codexMayResume: boolean;
  cliSessionMayResume: boolean;
}

/**
 * Checks whether a native CLI session already holds this exact request
 * prefix, so only the newest messages need to be sent to it.
 */
export async function probeCliSessionResume(params: {
  sessionResume?: boolean;
  conversationId?: string;
  nodeId?: string;
  modelAdapter?: ModelAdapter;
  projectedMessages: FlujoChatMessage[];
  codexSession?: CodexSessionMetadata;
  /** The request starts from a new checkpoint, so no session holds its prefix. */
  fresh?: boolean;
}): Promise<CliSessionResumeProbe> {
  const { sessionResume, conversationId, nodeId, modelAdapter, projectedMessages, codexSession, fresh } = params;
  let antigravityMayResume = false;
  let claudeMayResume = false;
  let codexMayResume = false;
  if (sessionResume && conversationId && nodeId && !fresh) {
    if (modelAdapter === 'antigravity-cli') {
      try {
        const checkpoint = await peekAntigravitySessionRecord(conversationId, nodeId);
        if (checkpoint) {
          const wireForCheck = toApiMessages(projectedMessages);
          antigravityMayResume = canResumeAntigravityHistory(checkpoint, {
            messages: wireForCheck,
            leadingSystemMessageCount: countLeadingSystemMessages(wireForCheck),
          });
        }
      } catch {
        antigravityMayResume = false;
      }
    } else if (modelAdapter === 'claude-cli') {
      try {
        const wireForCheck = toApiMessages(projectedMessages);
        claudeMayResume = await canResumeClaudeHistory(
          claudeSessionKey(conversationId, nodeId),
          wireForCheck,
          countLeadingSystemMessages(wireForCheck),
        );
      } catch {
        claudeMayResume = false;
      }
    } else if (modelAdapter === 'codex-cli') {
      try {
        const wireForCheck = toApiMessages(projectedMessages);
        codexMayResume = canResumeCodexHistory(
          codexSessionKey(conversationId, nodeId),
          wireForCheck,
          codexSession,
        );
      } catch {
        codexMayResume = false;
      }
    }
  }
  return {
    antigravityMayResume,
    claudeMayResume,
    codexMayResume,
    cliSessionMayResume: antigravityMayResume || claudeMayResume || codexMayResume,
  };
}

/** Applies a wire compaction outcome to the provider messages and archive snapshot. */
export function applyWireCompactionResult(params: {
  projectedMessages: FlujoChatMessage[];
  compaction: WireCompactionResult | null | undefined;
  modelInputForArchive: ModelInputSnapshot | undefined;
}): {
  effectiveMessages: FlujoChatMessage[];
  effectiveModelInput: ModelInputSnapshot | undefined;
} {
  const { projectedMessages, compaction, modelInputForArchive } = params;
  const effectiveModelInput = cloneModelInputSnapshot(modelInputForArchive);
  if (!compaction) return { effectiveMessages: projectedMessages, effectiveModelInput };
  markModelInputMessages(effectiveModelInput, compaction.summarizedMessageIds, 'summarized',
    'Folded into the conversation checkpoint sent in its place.');
  if (compaction.truncatedMessageIds?.length) {
    markModelInputMessages(effectiveModelInput, compaction.truncatedMessageIds, 'content-truncated',
      'Too large for one request: sent shortened, the whole message is stored where the marker says.');
  }
  recordContextCompaction(effectiveModelInput, compaction.event);
  return { effectiveMessages: compaction.wireMessages, effectiveModelInput };
}
