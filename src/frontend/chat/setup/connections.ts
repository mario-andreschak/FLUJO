import { useI18n } from '@/frontend/contexts/I18nContext';
import type { Reading } from '@/frontend/hooks/useReading';
import type { SetupComputer } from './connecting';

export const services = {
  anthropic: 'Claude', openai: 'OpenAI', openrouter: 'OpenRouter', requesty: 'Requesty', gemini: 'Google Gemini', azure: 'Azure OpenAI',
} as const;
export type KeyServiceName = keyof typeof services;

export const signIns = { chatgpt: 'ChatGPT', claude: 'Claude', antigravity: 'Google Antigravity' } as const;

export type SignIn = keyof typeof signIns;
export type Connection = SignIn | KeyServiceName | 'free' | 'local' | 'machine';

export const keysOf = <Key extends string>(names: Record<Key, string>) => Object.keys(names) as Key[];

export function useConnectionTitle(): (connection: Connection) => string {
  const { t } = useI18n();
  const names = { ...signIns, ...services, free: t('chat.connect.free'), local: t('chat.connect.local'), machine: t('chat.connect.machine') };
  return connection => names[connection];
}

/** The sign-ins this person can use on the computer FLUJO runs on. Nothing until that is known. */
export function signInsOn({ value: computer, failure }: Pick<Reading<SetupComputer>, 'value' | 'failure'>): readonly SignIn[] | undefined {
  const all = keysOf(signIns);
  if (!computer) return failure ? all : undefined;
  if (computer.maySignIn) return all;
  return all.filter(signIn => signIn === 'claude' && computer.mayUsePrograms);
}
