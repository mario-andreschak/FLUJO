/** What the user can change about files added to a chat, in Settings > Chat files (#1224). */
export interface ChatAttachmentSettings {
  /** How much of a long text goes with the message itself. Missing: 400,000 characters (about 100,000 words). */
  maxTextCharacters?: number;
}

export interface ChatAttachmentLimits {
  /**
   * Largest file sent to a model as raw bytes (images, sound, video, PDF).
   * Derived from the run input limit, so it follows that limit automatically.
   */
  maxInlineBytes: number;
  /** The AI reads the rest of a longer text itself, from the copy saved with the chat. */
  maxTextCharacters: number;
}

const MiB = 1024 * 1024;

export const MIN_TEXT_CHARACTERS = 1000;
export const DEFAULT_TEXT_CHARACTERS = 400_000;

/**
 * A run refuses input above its byte limit. Strings count twice (UTF-16) and
 * base64 adds a third, so one inline file gets a sixth of the limit and leaves
 * room for the rest of the conversation.
 */
export function inlineBytesForRunInputLimit(runInputLimitBytes: number): number {
  return Math.max(MiB, Math.floor(runInputLimitBytes / 6));
}

/** Settings as saved: a value below the smallest is raised, an unusable one dropped. */
export function normalizeChatAttachmentSettings(settings: ChatAttachmentSettings | undefined): ChatAttachmentSettings {
  const value: unknown = settings?.maxTextCharacters;
  const characters = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
  return Number.isFinite(characters) ? { maxTextCharacters: Math.max(MIN_TEXT_CHARACTERS, Math.round(characters)) } : {};
}

export function resolveChatAttachmentLimits(
  settings: ChatAttachmentSettings | undefined,
  machine: { maxInlineBytes: number },
): ChatAttachmentLimits {
  return {
    maxInlineBytes: machine.maxInlineBytes,
    maxTextCharacters: normalizeChatAttachmentSettings(settings).maxTextCharacters ?? DEFAULT_TEXT_CHARACTERS,
  };
}

/** Used until the server answers, and if it cannot: the smallest machine default. */
export const FALLBACK_CHAT_ATTACHMENT_LIMITS: ChatAttachmentLimits = {
  maxInlineBytes: inlineBytesForRunInputLimit(64 * MiB),
  maxTextCharacters: DEFAULT_TEXT_CHARACTERS,
};

/** What a chip says about one attachment; `code` picks the translated sentence. */
export type AttachmentNoteCode =
  | 'text'
  | 'text-extracted'
  | 'image'
  | 'image-converted'
  | 'image-reduced'
  /** Kept as it is because this computer cannot convert it (HEIC from iPhones). */
  | 'image-original'
  | 'pdf'
  | 'pdf-as-text'
  | 'pdf-no-text'
  | 'audio'
  | 'video'
  | 'archive'
  | 'name-only'
  | 'legacy-office'
  | 'too-large'
  | 'too-large-to-send'
  | 'disk-full'
  | 'failed';

/** `start`: the beginning goes with the message, and the AI reads the rest itself. The others were not read. */
export type AttachmentShortenedUnit = 'start' | 'page' | 'slide' | 'sheet' | 'file' | 'character';

/** The whole text of a long file: first as an upload, and once it is sent as part of the chat. */
export interface WholeAttachmentText {
  uploadId: string;
  characters: number;
  /** Where the AI reads it; set when the message is sent. */
  uri?: string;
}

export interface AttachmentNote {
  code: AttachmentNoteCode;
  /** Values for the translated sentence, e.g. `{ format: 'Word document' }`. */
  values?: Record<string, string | number>;
  /** Set when only part of the file was kept. */
  shortened?: { unit: AttachmentShortenedUnit; kept: number; total?: number };
}

/** Notes whose file content does not reach the model; only a short note does. */
export function isNameOnlyNote(note: AttachmentNote | undefined): boolean {
  return note?.code === 'name-only' || note?.code === 'legacy-office' || note?.code === 'too-large'
    || note?.code === 'too-large-to-send' || note?.code === 'disk-full' || note?.code === 'failed';
}
