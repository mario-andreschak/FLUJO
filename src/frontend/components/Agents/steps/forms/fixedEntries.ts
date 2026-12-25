import type { DecisionQuestion } from '@/utils/shared/modelDecision';
import type { EdgeConditionTarget } from '@/utils/shared/edgeConditions';

export interface AttachedFile {
  id: string;
  type: 'document' | 'audio' | 'image' | 'video';
  content: string;
  originalName?: string;
  mimeType?: string;
  transcript?: string;
}

export interface MessageEntry {
  kind: 'message';
  role: 'system' | 'user' | 'assistant';
  content: string;
  attachments?: AttachedFile[];
}

export interface ToolEntry {
  kind: 'toolCall';
  toolName: string;
  argumentsJson: string;
  result: string;
  executionMode?: 'mock' | 'real';
  serverName?: string;
  captureVariable?: string;
  resultFormat?: 'text' | 'json';
  onError?: 'continue' | 'fail';
  requireApproval?: boolean;
  onReject?: 'stop' | 'continue';
  rejectedText?: string;
}

export interface CheckEntry {
  kind: 'modelDecision';
  boundModel: string;
  captureVariable: string;
  question: DecisionQuestion;
  target?: EdgeConditionTarget;
  variable?: string;
  onFailure?: 'fail' | 'continue';
  failureValue?: string;
}

export interface PersonEntry {
  kind: 'humanGate';
  text: string;
  captureVariable?: string;
  onReject?: 'stop' | 'continue';
  rejectedText?: string;
}

export type FixedEntry = MessageEntry | ToolEntry | CheckEntry | PersonEntry;

/** What changes in an entry. An answer that comes late says it of the entry as it is by then. */
export type Patch<Entry> = Partial<Entry> | ((entry: Entry) => Partial<Entry>);

export const NEW_ENTRIES: Record<FixedEntry['kind'], FixedEntry> = {
  message: { kind: 'message', role: 'user', content: '' },
  toolCall: { kind: 'toolCall', executionMode: 'real', serverName: '', toolName: '', argumentsJson: '{}', result: '' },
  modelDecision: { kind: 'modelDecision', boundModel: '', captureVariable: 'check', question: { type: 'noul', instructions: '' } },
  humanGate: { kind: 'humanGate', text: '' },
};

const TEXT_FILE = /\.(txt|md|json|csv|html?|xml|js|ts|jsx|tsx|css|scss)$/i;

const kindOfFile = (mimeType: string): AttachedFile['type'] =>
  (['image', 'audio', 'video'] as const).find(kind => mimeType.startsWith(`${kind}/`)) ?? 'document';

export async function readAttachment(file: File): Promise<AttachedFile> {
  const mimeType = file.type || 'application/octet-stream';
  const isText = mimeType.startsWith('text/') || TEXT_FILE.test(file.name);
  const content = isText ? await file.text() : await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
  return { id: crypto.randomUUID(), type: kindOfFile(mimeType), content, originalName: file.name, mimeType };
}

/** The answers of a question as text, one in a line. */
export function answersAsText({ options }: DecisionQuestion): string {
  return Array.isArray(options) ? options.join('\n') : Object.entries(options ?? {}).map(([name, meaning]) => `${name}: ${meaning}`).join('\n');
}

export function answersFromText(type: DecisionQuestion['type'], text: string): DecisionQuestion['options'] {
  const lines = text.split('\n').map(line => line.trim()).filter(Boolean);
  if (type === 'noul') return undefined;
  if (type === 'score') return lines;
  return Object.fromEntries(lines.map(line => {
    const colon = line.indexOf(':');
    return colon < 0 ? [line, line] : [line.slice(0, colon).trim(), line.slice(colon + 1).trim()];
  }));
}

/** Values filled in later (`${var:…}`) make a text that is only JSON when it runs. */
const FILLED_IN_LATER = /\$\{(?:var|res):[^}]*\}/;

export function readArguments(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text || '{}');
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

export const areUsableArguments = (text: string) => readArguments(text) !== null || FILLED_IN_LATER.test(text);

export function isUnfinished(entry: FixedEntry): boolean {
  switch (entry.kind) {
    case 'message': return false;
    case 'toolCall': return !entry.toolName || (entry.executionMode === 'real' && !entry.serverName);
    case 'modelDecision': return !entry.boundModel || !entry.question.instructions.trim();
    case 'humanGate': return !entry.text.trim();
  }
}
