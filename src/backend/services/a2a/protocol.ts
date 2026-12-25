import type { A2AFile, A2APart, A2ATaskState } from '@/shared/types/a2a';

type Json = Record<string, unknown>;

function jsonObject(value: unknown): Json | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Json : undefined;
}

export function normalizeIncomingA2AParts(rawParts: unknown): A2APart[] {
  if (!Array.isArray(rawParts)) return [];
  const normalized: A2APart[] = [];
  for (const part of rawParts) {
    if (!part || typeof part !== 'object') continue;
    const record = part as Record<string, unknown>;
    const kind = record.kind ?? record.type;
    if ((kind === 'text' || kind === undefined) && typeof record.text === 'string') {
      normalized.push({
        kind: 'text',
        text: record.text,
        ...(record.metadata && typeof record.metadata === 'object' && !Array.isArray(record.metadata)
          ? { metadata: record.metadata as Record<string, unknown> }
          : {}),
      });
    } else if (kind === 'file') {
      const { name, mimeType, bytes, uri } = jsonObject(record.file) ?? {};
      const file: A2AFile = {
        ...(typeof name === 'string' && name ? { name } : {}),
        ...(typeof mimeType === 'string' && mimeType ? { mimeType } : {}),
        ...(typeof bytes === 'string' ? { bytes } : {}),
        ...(typeof uri === 'string' && /^https?:/i.test(uri) ? { uri } : {}),
      };
      if (file.bytes !== undefined || file.uri !== undefined) normalized.push({ kind: 'file', file });
    } else if (kind === 'data' && record.data !== undefined && record.data !== null) {
      normalized.push({
        kind: 'data',
        data: record.data,
        ...(record.metadata && typeof record.metadata === 'object' && !Array.isArray(record.metadata)
          ? { metadata: record.metadata as Record<string, unknown> }
          : {}),
      });
    }
  }
  return normalized;
}

export function extractTextFromA2AParts(parts: readonly A2APart[]): string {
  const chunks: string[] = [];
  for (const part of parts) {
    if (part.kind === 'text') {
      if (part.text.trim()) chunks.push(part.text);
    } else if (part.kind === 'data') {
      chunks.push(JSON.stringify(part.data));
    }
  }
  return chunks.join('\n\n').trim();
}

function textOfParts(holder: unknown): string {
  return extractTextFromA2AParts(normalizeIncomingA2AParts(jsonObject(holder)?.parts));
}

/** The text of one artifact as it was written: an agent that writes in pieces leaves one part per piece. */
export function textOfArtifact(artifact: unknown): string {
  return normalizeIncomingA2AParts(jsonObject(artifact)?.parts)
    .map((part) => (part.kind === 'text' ? part.text : part.kind === 'data' ? `\n\n${JSON.stringify(part.data)}\n\n` : ''))
    .join('');
}

/** The pictures and other files of a message or an artifact. */
export function filesOf(holder: unknown): A2AFile[] {
  return normalizeIncomingA2AParts(jsonObject(holder)?.parts).flatMap((part) => (part.kind === 'file' ? [part.file] : []));
}

/** The agent's last message in the history that answers the person's last one. */
function lastReplyIn(history: unknown): string {
  if (!Array.isArray(history)) return '';
  const lastUser = history.map((entry) => jsonObject(entry)?.role).lastIndexOf('user');
  if (lastUser < 0) return '';
  return textOfParts(history.slice(lastUser + 1).reverse().find((entry) => jsonObject(entry)?.role === 'agent'));
}

/** What an agent says about its work: a message, or a task with its state. */
export interface A2AReport {
  answer: string;
  state: A2ATaskState;
  contextId?: string;
  taskId?: string;
  files?: A2AFile[];
}

const HAS_A_REASON = new Set<A2ATaskState>(['auth-required', 'canceled', 'failed', 'rejected']);

export function readA2AReport(result: unknown): A2AReport {
  const report = jsonObject(result);
  if (!report) throw new Error('The agent answered in a form FLUJO does not understand.');
  const text = (value: unknown) => (typeof value === 'string' && value ? value : undefined);
  const contextId = text(report.contextId) ?? text(report.sessionId);
  if (report.kind === 'message' || Array.isArray(report.parts)) {
    const taskId = text(report.taskId);
    return { answer: textOfParts(report), state: 'completed', files: filesOf(report), ...(contextId ? { contextId } : {}), ...(taskId ? { taskId } : {}) };
  }
  const status = jsonObject(report.status) ?? {};
  const state = (text(status.state) ?? (report.kind === 'task' ? 'unknown' : 'completed')) as A2ATaskState;
  const artifacts: unknown[] = Array.isArray(report.artifacts) ? report.artifacts : [];
  const written = artifacts.map((artifact) => textOfArtifact(artifact).trim()).filter(Boolean).join('\n\n');
  const said = textOfParts(status.message) || lastReplyIn(report.history);
  const answer = HAS_A_REASON.has(state)
    ? said || written
    : state === 'input-required' && written && said && written !== said
      ? `${written}\n\n${said}`
      : written || said;
  const taskId = text(report.id);
  return { answer, state, files: [...artifacts, status.message].flatMap(filesOf), ...(contextId ? { contextId } : {}), ...(taskId ? { taskId } : {}) };
}
