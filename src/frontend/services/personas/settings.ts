"use client";

import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import { contentDispositionFilename } from '@/shared/contentDisposition';
import type {
  PersonaExportPreview,
  PersonaExportSelection,
  PersonaSettingsOptions,
} from '@/shared/types/enduringAgent';
import { answerOf } from '@/frontend/utils/request';

const BASE = '/v1/personas';

function personaPath(personaId: string, suffix = ''): string {
  return `${BASE}/${encodeURIComponent(personaId)}${suffix}`;
}

async function json<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(withWorkspaceUrl(path), body === undefined ? undefined : {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return answerOf<T>(response);
}

function attachmentFilename(response: Response): string {
  return contentDispositionFilename(response.headers.get('Content-Disposition')) ?? 'persona-configuration.flujo.json';
}

export const personaSettingsService = {
  options(): Promise<PersonaSettingsOptions> {
    return json<PersonaSettingsOptions>(`${BASE}/settings-options`);
  },
  exportPreview(
    personaId: string,
    selection: PersonaExportSelection,
  ): Promise<PersonaExportPreview> {
    return json<PersonaExportPreview>(
      personaPath(personaId, '/export-preview'),
      selection,
    );
  },
  async exportConfiguration(
    personaId: string,
    selection: PersonaExportSelection,
  ): Promise<{ blob: Blob; filename: string; sha256?: string }> {
    const response = await fetch(
      withWorkspaceUrl(personaPath(personaId, '/export')),
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(selection),
      },
    );
    if (!response.ok) await answerOf(response);
    return {
      blob: await response.blob(),
      filename: attachmentFilename(response),
      sha256: response.headers.get('X-Content-SHA256') ?? undefined,
    };
  },
};
