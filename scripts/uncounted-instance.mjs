/** Variables for a FLUJO that a script starts: no person uses it, so it must not count as a daily user or look for newer versions. */
export const UNCOUNTED_INSTANCE = Object.freeze({
  FLUJO_TELEMETRY_URL: 'http://127.0.0.1:9/disabled-telemetry',
  NEXT_TELEMETRY_DISABLED: '1',
  NO_UPDATE_NOTIFIER: '1',
});

/** The same for `docker run`. */
export const UNCOUNTED_CONTAINER = Object.freeze(Object.entries(UNCOUNTED_INSTANCE).flatMap(([name, value]) => ['--env', `${name}=${value}`]));
