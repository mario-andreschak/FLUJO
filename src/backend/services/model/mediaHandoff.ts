import OpenAI from 'openai';
import { createLogger } from '@/utils/logger';
import {
  getRunResourceLocalPath,
  readRunResource,
} from '@/backend/services/runResources';
import { runResourceUriInChat } from '@/backend/services/runResources/inChat';
import { getHarnessExecution } from '@/backend/services/harness/executionScope';
import type { ModelMediaPart } from '@/shared/types/model/media';

const log = createLogger('backend/services/model/mediaHandoff');

type WirePart = Record<string, unknown>;

function nestedPart(value: unknown): WirePart | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as WirePart
    : undefined;
}

/**
 * Refresh the host-local projection of persisted media before building model
 * context. `resourceUri` remains the durable identity, while `localPath` is the
 * directly useful reference for filesystem-backed tools. Resolving here also
 * repairs conversations written before local paths were added or after the
 * FLUJO data directory was relocated.
 */
export async function materializeRunResourceMediaPaths(
  parts: ModelMediaPart[],
  commitDurableMutation?: <T>(task: () => Promise<T>) => Promise<T>,
  conversationId?: string,
): Promise<ModelMediaPart[]> {
  let changed = false;
  const resolved = await Promise.all(parts.map(async (part) => {
    if (!part.resourceUri?.startsWith('flujo://run/')) return part;
    const resolve = async () => getRunResourceLocalPath(await runResourceUriInChat(part.resourceUri!, conversationId));
    const localPath = commitDurableMutation
      ? await commitDurableMutation(resolve)
      : await resolve();
    if (localPath === part.localPath) return part;
    changed = true;
    const { localPath: _stalePath, ...withoutPath } = part;
    return localPath ? { ...withoutPath, localPath } : withoutPath;
  }));
  return changed ? resolved : parts;
}

export function partInputModality(part: WirePart): 'image' | 'audio' | 'video' | 'file' | undefined {
  if (part.type === 'image_url' || part.type === 'input_image') return 'image';
  if (part.type === 'audio_url' || part.type === 'input_audio') return 'audio';
  if (part.type === 'video_url' || part.type === 'input_video') return 'video';
  if (part.type === 'file' || part.type === 'input_file') return 'file';
  return undefined;
}

/** The input kinds a model's catalogue entry says it reads; empty when unknown. */
export function supportedInputModalities(inputModalities?: string[]): Set<string> {
  const supported = new Set((inputModalities ?? []).map(value => value.toLowerCase()));
  if (supported.has('vision')) supported.add('image');
  if (supported.has('document') || supported.has('pdf')) supported.add('file');
  return supported;
}

export function attachedFileName(part: WirePart): string | undefined {
  const file = nestedPart(part.file) ?? part;
  const name = file.filename ?? file.name;
  return typeof name === 'string' && name.trim() ? name.trim() : undefined;
}

const MODALITY_WORDS: Record<string, string> = {
  image: 'images',
  audio: 'audio',
  video: 'video',
  file: 'files of this type',
};

/** What the model reads instead of an attachment it cannot take. */
export function unsupportedMediaNote(part: WirePart, modality: string): string {
  const name = attachedFileName(part);
  return `[Attachment${name ? ` "${name}"` : ''} not sent: this model cannot read ${MODALITY_WORDS[modality] ?? modality}.]`;
}

/**
 * Respect explicit provider capability metadata. Unknown catalogues stay
 * permissive for backward compatibility. A model that explicitly advertises
 * text-only input gets a short note in place of each attachment it cannot
 * read, so neither the model nor the person is left guessing (#1224).
 */
export function filterUnsupportedMediaInputs(
  messages: OpenAI.ChatCompletionMessageParam[],
  inputModalities?: string[],
): OpenAI.ChatCompletionMessageParam[] {
  if (!inputModalities?.length) return messages;
  const supported = supportedInputModalities(inputModalities);

  return messages.map(message => {
    if (!Array.isArray(message.content)) return message;
    let changed = false;
    const content = message.content.map(rawPart => {
      const part: WirePart = { ...rawPart };
      const modality = partInputModality(part);
      if (!modality || supported.has(modality)) return rawPart;
      changed = true;
      return { type: 'text', text: unsupportedMediaNote(part, modality) } as typeof rawPart;
    });
    return changed
      ? { ...message, content } as OpenAI.ChatCompletionMessageParam
      : message;
  });
}

function referencedUri(part: WirePart): string | undefined {
  if (part.type === 'image_url') {
    const url = nestedPart(part.image_url)?.url;
    return typeof url === 'string' ? url : undefined;
  }
  if (part.type === 'audio_url') {
    const url = nestedPart(part.audio_url)?.url;
    return typeof url === 'string' ? url : undefined;
  }
  if (part.type === 'video_url') {
    const url = nestedPart(part.video_url)?.url;
    return typeof url === 'string' ? url : undefined;
  }
  if (part.type === 'file' || part.type === 'input_file') {
    const file = nestedPart(part.file) ?? part;
    const uri = file.file_data ?? file.file_url ?? file.url;
    return typeof uri === 'string' ? uri : undefined;
  }
  return undefined;
}

function replaceReferencedUri(
  part: WirePart,
  dataUrl: string,
  mimeType: string,
  blob: string,
  strictOpenAiAudioFormats: boolean,
): WirePart {
  if (part.type === 'image_url') {
    return { ...part, image_url: { ...nestedPart(part.image_url), url: dataUrl } };
  }
  if (part.type === 'video_url') {
    return {
      ...part,
      video_url: { ...nestedPart(part.video_url), url: dataUrl, mime_type: mimeType },
    };
  }
  if (part.type === 'audio_url') {
    const format =
      mimeType === 'audio/mpeg' ? 'mp3'
        : mimeType === 'audio/wav' || mimeType === 'audio/x-wav' ? 'wav'
          : undefined;
    if (format) {
      return { type: 'input_audio', input_audio: { data: blob, format } };
    }
    // OpenAI's input_audio contract accepts only MP3/WAV. Never relabel OGG,
    // FLAC or M4A bytes as WAV: that corrupts the declared format and still
    // fails at the provider. Keep the companion artifact summary/path as the
    // usable fallback. Native adapters (for example Gemini) remain permissive
    // and receive their supported MIME as an inline audio URL.
    return strictOpenAiAudioFormats
      ? {
          type: 'text',
          text: `[${mimeType} audio attachment is available as an artifact but this OpenAI input channel accepts only MP3 or WAV]`,
        }
      : {
          ...part,
          audio_url: { ...nestedPart(part.audio_url), url: dataUrl, mime_type: mimeType },
        };
  }
  if (part.type === 'file' || part.type === 'input_file') {
    const file = nestedPart(part.file) ?? part;
    return {
      type: 'file',
      file: {
        ...file,
        file_data: dataUrl,
        mime_type: mimeType,
      },
    };
  }
  return part;
}

/**
 * Resolve durable flujo:// media references at the last possible moment.
 *
 * The conversation and the pre-flight wire keep only small URIs, so history
 * storage, debugger snapshots, cache fingerprints, and context estimates do not
 * balloon with base64. Native/provider adapters receive ordinary data URLs.
 *
 * An unresolvable reference DEGRADES rather than throwing. Tool-produced media
 * flows through here on every turn now, and run resources are swept on a
 * retention timer, so a replayed or long-lived conversation will legitimately
 * contain references whose payload is gone. Failing the whole model call over a
 * missing thumbnail would turn a cosmetic gap into a dead flow; the model gets
 * an explicit note instead and can carry on.
 */
export async function hydrateRunResourceMedia(
  messages: OpenAI.ChatCompletionMessageParam[],
  nodeId?: string,
  options: {
    conversationId?: string;
    strictOpenAiAudioFormats?: boolean;
    commitDurableMutation?: <T>(task: () => Promise<T>) => Promise<T>;
  } = {},
): Promise<OpenAI.ChatCompletionMessageParam[]> {
  return Promise.all(messages.map(async (message) => {
    if (!Array.isArray(message.content)) return message;
    const content = await Promise.all(message.content.map(async (rawPart) => {
      const part: WirePart = { ...rawPart };
      const rawUri = referencedUri(part);
      if (!rawUri?.startsWith('flujo://run/')) return rawPart;
      const uri = await runResourceUriInChat(rawUri, options.conversationId);
      let read: Awaited<ReturnType<typeof readRunResource>> = null;
      try {
        const load = () => readRunResource(uri, getHarnessExecution() ? undefined : {
            at: Date.now(),
            source: 'node',
            nodeId,
          });
        read = options.commitDurableMutation
          ? await options.commitDurableMutation(load)
          : await load();
      } catch (error) {
        if ((error as { code?: unknown })?.code === 'flow_execution_authority_lost') throw error;
        log.warn(`Failed to read media run resource ${uri}; sending a placeholder instead`, error);
      }
      const contentItem = read?.contents.contents[0];
      const blob =
        contentItem && typeof (contentItem as { blob?: unknown }).blob === 'string'
          ? (contentItem as { blob: string }).blob
          : undefined;
      if (!read || !blob) {
        log.warn(`Media run resource is unavailable, degrading to a text note: ${uri}`);
        return {
          type: 'text',
          text: `[media attachment unavailable — its stored payload (${uri}) could not be read; it may have passed the run-resource retention window]`,
        } as typeof rawPart;
      }
      const mimeType =
        (contentItem as { mimeType?: string }).mimeType ??
        read.entry.mimeType ??
        'application/octet-stream';
      return replaceReferencedUri(
        part,
        `data:${mimeType};base64,${blob}`,
        mimeType,
        blob,
        options.strictOpenAiAudioFormats === true,
      );
    }));
    return { ...message, content } as OpenAI.ChatCompletionMessageParam;
  }));
}
