import type { InstallMode } from '@/utils/paths';

const COMMANDS: Partial<Record<InstallMode, string>> = {
  container: 'docker compose exec flujo node scripts/accounts-cli.mjs',
  git: 'npm run users --',
};

/** What somebody types on the computer FLUJO runs on to manage who signs in. Each kind of installation keeps its people somewhere else. */
export const usersCommand = (installMode: InstallMode = 'npm'): string => COMMANDS[installMode] ?? 'npx flujo-ai users';
