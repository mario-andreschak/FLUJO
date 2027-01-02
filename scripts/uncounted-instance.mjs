import path from 'node:path';

/** Variables for a FLUJO that a script starts: no person uses it, so it must not count as a daily user, look for newer versions or fetch the browser of the browser app before an agent needs it. */
export const UNCOUNTED_INSTANCE = Object.freeze({
  FLUJO_TELEMETRY_URL: 'http://127.0.0.1:9/disabled-telemetry',
  NEXT_TELEMETRY_DISABLED: '1',
  NO_UPDATE_NOTIFIER: '1',
  FLUJO_SKIP_PATCHRIGHT_DOWNLOAD: '1',
});

/**
 * A FLUJO that a script starts keeps what it starts with in its own data folder: it neither reads nor changes the .env.local of the
 * checkout, also not through Next itself, which takes a marked environment as it is.
 */
export const ownStartValues = (dataDir) => ({
  FLUJO_DATA_DIR: dataDir, FLUJO_BOOTSTRAP_DIR: path.resolve(dataDir), __NEXT_PROCESSED_ENV: 'true',
});

/** The same for a script that is itself the FLUJO it starts. What the caller chose stays. */
export function leaveUncounted(env) {
  for (const [name, value] of Object.entries(UNCOUNTED_INSTANCE)) env[name] ??= value;
}

/** The same for `docker run`. */
export const UNCOUNTED_CONTAINER = Object.freeze(Object.entries(UNCOUNTED_INSTANCE).flatMap(([name, value]) => ['--env', `${name}=${value}`]));
