import type OpenAI from 'openai';
import type { ChatAttachmentLimits } from '@/shared/chatAttachments/limits';
import type { Model } from '@/shared/types/model';
import { antigravityInputs } from '@/shared/types/model/antigravityInputs';
import { resolveModelAdapter } from '@/shared/types/model/provider';
import { parseDataUrl } from '@/backend/services/model/adapters/messageUtils';
import {
  attachedFileName,
  filterUnsupportedMediaInputs,
  hydrateRunResourceMedia,
  supportedInputModalities,
} from '@/backend/services/model/mediaHandoff';
import { createLogger } from '@/utils/logger';
import { audioInputFor, modelHearsAudio, type AudioAbility } from './audioInput';
import { transcribeChatAudio, type Transcriber } from './audioTranscript';
import { currentChatAttachmentLimits } from './limits';
import { cachedPdfPages } from './pdfPageImages';
import { cachedPdfText } from './pdfTextCache';

const log = createLogger('backend/services/chatAttachments/modelInput');

type Message = OpenAI.ChatCompletionMessageParam;
type ModelIdentity = Pick<Model, 'provider' | 'adapter' | 'inputModalities'> & Partial<Pick<Model, 'name' | 'visionInputCapability' | 'contextWindow'>>;

/**
 * Whether a model reads PDF files itself. A catalogue entry decides when there
 * is one; otherwise the adapters that pass PDFs through to their provider do.
 */
export function modelReadsPdf(model: ModelIdentity): boolean {
  const known = supportedInputModalities(model.inputModalities);
  if (known.size > 0) return known.has('file');
  switch (resolveModelAdapter(model.provider, model.adapter)) {
    case 'anthropic':
    case 'gemini':
    case 'claude-cli':
    case 'openai-responses':
      return true;
    case 'openai':
    case 'azure':
      return model.provider === undefined || model.provider === 'openai' || model.provider === 'azure';
    default:
      return false;
  }
}

/**
 * Whether a model sees pictures: its vision setting or catalogue entry
 * decides; otherwise the adapters whose providers all take images do.
 */
export function modelSeesImages(model: ModelIdentity): boolean {
  if (model.visionInputCapability === 'supported') return true;
  if (model.visionInputCapability === 'unsupported') return false;
  const known = supportedInputModalities(model.inputModalities);
  if (known.size > 0) return known.has('image');
  switch (resolveModelAdapter(model.provider, model.adapter)) {
    case 'anthropic':
    case 'gemini':
    case 'claude-cli':
    case 'codex-cli':
      return true;
    case 'antigravity-cli':
      return antigravityInputs(model.name).visionInputCapability === 'supported';
    default:
      return false;
  }
}

function pdfDataUrl(part: Record<string, unknown>): string | undefined {
  if (part.type !== 'file' && part.type !== 'input_file') return undefined;
  const file = (part.file && typeof part.file === 'object' ? part.file : part) as Record<string, unknown>;
  const url = file.file_data ?? file.url ?? file.file_url;
  if (typeof url !== 'string' || !url.startsWith('data:')) return undefined;
  const mime = typeof file.mime_type === 'string' ? file.mime_type : parseDataUrl(url)?.mimeType;
  return mime === 'application/pdf' ? url : undefined;
}

const pagesText = (pages: number) => `${pages} ${pages === 1 ? 'page' : 'pages'}`;
const pageRange = (count: number) => (count === 1 ? 'page 1' : `pages 1-${count}`);

/** About what one page picture costs a vision model, in tokens. */
const TOKENS_PER_PAGE_PICTURE = 1600;
/** Used when a model does not say how much it can read at once. */
const ASSUMED_CONTEXT_WINDOW = 200_000;

/**
 * Pages drawn as pictures: as many as fit in half of the model's context
 * window, at least one.
 */
export function pagePictureCount(model: ModelIdentity): number {
  const window = model.contextWindow && model.contextWindow > 0 ? model.contextWindow : ASSUMED_CONTEXT_WINDOW;
  return Math.max(1, Math.floor((window / 2) / TOKENS_PER_PAGE_PICTURE));
}

/** A PDF as an AI reads it that gets no PDF files: its text, and as many `pictures` of its pages. */
export async function pdfForReading(
  bytes: Buffer,
  name: string,
  { pictures: maxPages, limits, because = '' }: { pictures: number; limits: ChatAttachmentLimits; because?: string },
): Promise<Array<OpenAI.ChatCompletionContentPartText | OpenAI.ChatCompletionContentPartImage>> {
  const label = `PDF "${name}"`;
  let pdf: Awaited<ReturnType<typeof cachedPdfText>>;
  try {
    pdf = await cachedPdfText(bytes, limits);
  } catch (error) {
    log.warn('Could not read a PDF for an AI that gets no PDF files', error);
    return [{ type: 'text', text: `[${label} not sent: it could not be read.]` }];
  }
  const textPart = pdf.cut ? `; the first ${limits.maxTextCharacters} characters of its text` : '';

  if (maxPages > 0) {
    try {
      const pictures = await cachedPdfPages(bytes, { maxPages, maxBytes: limits.maxInlineBytes });
      if (pictures.images.length > 0) {
        const shown = pictures.images.length;
        const rest = shown < pdf.pages
          ? ` Pages ${shown + 1}-${pdf.pages} were not drawn, to leave room in the conversation${pdf.hasText ? '; their text is included' : ''}.`
          : '';
        const head = pdf.hasText
          ? `[${label} (${pagesText(pdf.pages)}${textPart}). ${because}FLUJO sent its text and pictures of ${pageRange(shown)}.${rest}]\n${pdf.text}`
          : `[${label} (${pagesText(pdf.pages)}) has no text layer (it may be a scan). ${because}FLUJO sent pictures of ${pageRange(shown)}.${rest}]`;
        return [
          { type: 'text', text: head },
          ...pictures.images.flatMap(image => [
            { type: 'text' as const, text: `[Page ${image.page} of "${name}"]` },
            { type: 'image_url' as const, image_url: { url: image.dataUrl } },
          ]),
        ];
      }
    } catch (error) {
      log.warn('Could not draw PDF pages for a model that sees images; sending text instead', error);
    }
  }
  if (!pdf.hasText) {
    return [{ type: 'text', text: `[${label} (${pagesText(pdf.pages)}) not sent: ${because ? 'this model cannot read PDF files and this one' : 'it'} has no text layer (it may be a scan)${because ? '' : ', and its pages could not be drawn'}.]` }];
  }
  return [{ type: 'text', text: `[${label} (${pagesText(pdf.pages)}${textPart}). ${because}FLUJO sent its text:]\n${pdf.text}` }];
}

/**
 * iPhone photos (HEIC with HEVC) cannot be converted without a patent-encumbered
 * decoder, so the chat keeps the original. Only Gemini reads it directly.
 */
function heicImageMime(part: Record<string, unknown>): string | undefined {
  if (part.type !== 'image_url') return undefined;
  const image = part.image_url && typeof part.image_url === 'object' ? part.image_url as Record<string, unknown> : undefined;
  const url = image?.url;
  const mime = typeof url === 'string' ? parseDataUrl(url)?.mimeType.toLowerCase() : undefined;
  return mime === 'image/heic' || mime === 'image/heif' ? mime : undefined;
}

/** The chat composer puts `[Attached file "name" …]` right before each attachment. */
export function composerFileName(previous: unknown): string | undefined {
  const text = (previous as { type?: unknown; text?: unknown } | undefined)?.type === 'text'
    ? (previous as { text: unknown }).text
    : undefined;
  return typeof text === 'string' ? /^\[Attached file "([^"]+)"/.exec(text)?.[1] : undefined;
}

export function isTranscriptPart(part: unknown): boolean {
  const record = part as { type?: unknown; text?: unknown } | undefined;
  return record?.type === 'text' && typeof record.text === 'string' && record.text.startsWith('[Audio transcript]:');
}

function storedUriNeedsAdaptation(
  part: Record<string, unknown>,
  parts: readonly unknown[],
  { readsPdf, readsHeic, hears }: { readsPdf: boolean; readsHeic: boolean; hears: AudioAbility },
): boolean {
  if (!readsPdf && (part.type === 'file' || part.type === 'input_file')) {
    const file = (part.file && typeof part.file === 'object' ? part.file : part) as Record<string, unknown>;
    const uri = file.file_data ?? file.url ?? file.file_url;
    return typeof uri === 'string' && uri.startsWith('flujo://run/');
  }
  if (hears === 'no' && part.type === 'audio_url') {
    const url = (part.audio_url as { url?: unknown } | undefined)?.url;
    return typeof url === 'string' && url.startsWith('flujo://run/');
  }
  if (!readsHeic && part.type === 'image_url') {
    const url = (part.image_url as { url?: unknown } | undefined)?.url;
    return typeof url === 'string' && url.startsWith('flujo://run/')
      && parts.some(p => /image\/hei[cf]/i.test(String((p as { text?: unknown } | undefined)?.text ?? '')));
  }
  return false;
}

export interface MediaAdaptationHydrateOptions {
  conversationId?: string;
  nodeId?: string;
  commitDurableMutation?: <T>(task: () => Promise<T>) => Promise<T>;
}

/**
 * Fit attachments to the model about to answer (#1224): a model that cannot
 * read PDFs gets their text, plus pictures of their pages when it sees
 * images; a model that cannot listen gets a transcript of each sound file; a
 * model that cannot read HEIC photos gets a note; and a model whose catalogue
 * lists its inputs gets a short note in place of every other attachment it
 * cannot read. Nothing is dropped silently.
 */
export async function adaptMediaInputsForModel(
  messages: Message[],
  model: ModelIdentity,
  loadLimits: () => Promise<ChatAttachmentLimits> = currentChatAttachmentLimits,
  transcriber: Transcriber = transcribeChatAudio,
  hydrateOptions?: MediaAdaptationHydrateOptions,
): Promise<Message[]> {
  const route = resolveModelAdapter(model.provider, model.adapter);
  const modalities = model.inputModalities?.length
    ? model.inputModalities
    : route === 'antigravity-cli' ? antigravityInputs(model.name).inputModalities : model.inputModalities;
  const readsPdf = modelReadsPdf(model);
  const readsHeic = route === 'gemini' || route === 'antigravity-cli';
  const hears: AudioAbility = modelHearsAudio(model);
  let limits: ChatAttachmentLimits | undefined;
  const adapted: Message[] = [];
  for (const message of messages) {
    if (!Array.isArray(message.content)) { adapted.push(message); continue; }
    let changed = false;
    const content: unknown[] = [];
    const parts: unknown[] = message.content;
    for (const [index, rawPart] of parts.entries()) {
      let currentRaw = rawPart;
      const initialPart = rawPart as Record<string, unknown>;
      if (storedUriNeedsAdaptation(initialPart, parts, { readsPdf, readsHeic, hears })) {
        const [hydrated] = await hydrateRunResourceMedia(
          [{ role: 'user', content: [rawPart as OpenAI.ChatCompletionContentPart] }],
          hydrateOptions?.nodeId,
          hydrateOptions,
        );
        currentRaw = Array.isArray(hydrated?.content) ? (hydrated.content[0] ?? rawPart) : rawPart;
        if (currentRaw !== rawPart) changed = true;
      }
      const part = currentRaw as Record<string, unknown>;
      const pdf = readsPdf ? undefined : pdfDataUrl(part);
      const heic = readsHeic ? undefined : heicImageMime(part);
      if (pdf) {
        limits ??= await loadLimits();
        content.push(...await pdfForReading(
          Buffer.from(parseDataUrl(pdf)?.base64 ?? '', 'base64'),
          attachedFileName(part) ?? composerFileName(parts[index - 1]) ?? 'attachment.pdf',
          { pictures: modelSeesImages(model) ? pagePictureCount(model) : 0, limits, because: 'This model cannot read PDF files, so ' },
        ));
      } else if (heic) {
        content.push({ type: 'text', text: `[Attachment not sent: this model cannot read ${heic === 'image/heic' ? 'HEIC' : 'HEIF'} photos. Ask for a JPEG or PNG copy if it matters.]` });
      } else {
        const audio = await audioInputFor(part, {
          model,
          hears,
          name: composerFileName(parts[index - 1]),
          transcriptFollows: isTranscriptPart(parts[index + 1]),
          transcriber,
        });
        if (!audio) { content.push(currentRaw); continue; }
        content.push(...audio);
      }
      changed = true;
    }
    adapted.push(changed ? { ...message, content } as Message : message);
  }
  const unchanged = adapted.every((message, index) => message === messages[index]);
  return filterUnsupportedMediaInputs(unchanged ? messages : adapted, modalities);
}
