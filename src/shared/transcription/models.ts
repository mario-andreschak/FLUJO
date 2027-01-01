import type { Model } from '@/shared/types/model';

type SpeechModel = Pick<Model, 'id' | 'name' | 'provider' | 'adapter' | 'ownerCredentialBinding'>;

const SAYS_SO = /whisper|transcri|speech[-_ ]?to[-_ ]?text|\bstt\b/i;

/** Only its service knows whether it writes down speech. Models from before adapters existed speak the format of OpenAI too. */
export const takesSound = ({ provider, adapter }: Pick<Model, 'provider' | 'adapter'>): boolean =>
  provider !== 'azure' && (adapter === undefined || adapter === 'openai' || adapter === 'openai-responses');

/** Which model writes down speech: the one a person chose, otherwise the first whose name says that it does. */
export function speechModelOf<One extends SpeechModel>(models: readonly One[], chosen: string | undefined): { possible: One[]; used: One | undefined } {
  const possible = models.filter(model => takesSound(model) && model.ownerCredentialBinding === undefined);
  return { possible, used: possible.find(({ id }) => id === chosen) ?? possible.find(({ name }) => SAYS_SO.test(name)) };
}
