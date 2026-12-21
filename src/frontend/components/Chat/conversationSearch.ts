import type { ChatMessage } from './chatApiContent';
import { resolveRenderableMessages } from './messageWindowModel';

const MAX_TOOL_INDEX_CHARS = 16 * 1024;

export interface SearchableBubble {
  bubbleId: string;
  renderableIndex: number;
  textLower: string;
}

export interface ConversationSearchMatch {
  bubbleId: string;
  renderableIndex: number;
  occurrenceCount: number;
}

function extractPlainContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((part) => {
      if (typeof part === 'string') return part;
      if (!part || typeof part !== 'object') return '';
      const record = part as Record<string, unknown>;
      if (typeof record.text === 'string') return record.text;
      return typeof record.content === 'string' ? record.content : '';
    })
    .filter(Boolean)
    .join('\n');
}

function boundedSlice(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0) return '';
  return value.length > MAX_TOOL_INDEX_CHARS
    ? value.slice(0, MAX_TOOL_INDEX_CHARS)
    : value;
}

/**
 * Builds a pre-lowercased search index over every renderable bubble in a
 * conversation, including multipart text, attachments, media transcripts, and
 * paired tool call names, arguments, and inline tool results.
 */
export function buildSearchableBubbles(messages: ChatMessage[]): SearchableBubble[] {
  const projection = resolveRenderableMessages(messages);
  const { renderableMessages, grouping } = projection;
  const searchable: SearchableBubble[] = [];

  for (let i = 0; i < renderableMessages.length; i += 1) {
    const message = renderableMessages[i];
    const bubbleId = message.id || `msg-${i}`;
    const chunks: string[] = [];

    if (message.role === 'tool') {
      const toolBody = boundedSlice(message.content);
      if (toolBody) chunks.push(toolBody);
    } else {
      const body = extractPlainContent(message.content);
      if (body) chunks.push(body);
    }

    if (Array.isArray(message.attachments)) {
      for (const attachment of message.attachments) {
        if (attachment.originalName) chunks.push(attachment.originalName);
      }
    }

    if (Array.isArray(message.media)) {
      for (const part of message.media) {
        if (part.name) chunks.push(part.name);
        if (part.transcript) chunks.push(part.transcript);
      }
    }

    const pairs = grouping.pairsByAnchorId.get(bubbleId);
    if (pairs && pairs.length > 0) {
      for (const pair of pairs) {
        if (pair.toolCall.function?.name) {
          chunks.push(pair.toolCall.function.name);
        }
        const args = boundedSlice(pair.toolCall.function?.arguments);
        if (args) chunks.push(args);
        const resultText = boundedSlice(pair.result?.content);
        if (resultText) chunks.push(resultText);
      }
    }

    const combined = chunks.join('\n').toLowerCase();
    if (combined.length > 0) {
      searchable.push({
        bubbleId,
        renderableIndex: i,
        textLower: combined,
      });
    }
  }

  return searchable;
}

/**
 * Finds all renderable message bubbles matching `query` (case-insensitive),
 * ordered chronologically from top of conversation to bottom.
 */
export function findConversationSearchMatches(
  searchableBubbles: readonly SearchableBubble[],
  query: string,
): ConversationSearchMatch[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];

  const matches: ConversationSearchMatch[] = [];
  for (const entry of searchableBubbles) {
    let from = 0;
    let count = 0;
    while (from <= entry.textLower.length - needle.length) {
      const hit = entry.textLower.indexOf(needle, from);
      if (hit === -1) break;
      count += 1;
      from = hit + needle.length;
    }
    if (count > 0) {
      matches.push({
        bubbleId: entry.bubbleId,
        renderableIndex: entry.renderableIndex,
        occurrenceCount: count,
      });
    }
  }
  return matches;
}
