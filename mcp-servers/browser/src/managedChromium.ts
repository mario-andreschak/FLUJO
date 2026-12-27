// The Chromium that Patchright drives is downloaded per computer, never shipped. When it is missing (a fresh
// desktop install, a cleared cache), the browser tool downloads it once and starts again, instead of failing
// until someone runs the installer by hand (#1857).

const MISSING_BROWSER = /Executable doesn't exist/i;
const ANOTHER_INSTALLER_AT_WORK = /An active lockfile is found/;
const REASON_CHARS = 300;

export type ChromiumInstaller = () => Promise<void>;

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error ?? '');
}

export function isMissingManagedBrowser(error: unknown): boolean {
  return MISSING_BROWSER.test(errorText(error));
}

/** The first line of a launch error, short enough for a tool result, without credentials in URLs. */
export function launchFailureReason(error: unknown): string {
  const line = errorText(error)
    .split(/\r?\n/)
    .map((part) => part.trim())
    .find(Boolean) ?? 'unknown error';
  const safe = line.replace(/(https?:\/\/)[^/@\s]+@/gi, '$1[REDACTED]@');
  return safe.length > REASON_CHARS ? `${safe.slice(0, REASON_CHARS - 3)}...` : safe;
}

/** Its first line names the cause. The output of the installer follows it. */
export function installFailure(ended: string, output: string): Error {
  const cause = /^Error: .+/m.exec(output)?.[0] ?? output.trim().split(/\r?\n/).pop();
  return new Error(`Downloading Chromium failed: ${ended}: ${launchFailureReason(cause)}\n${output}`);
}

/** Patchright's installer waits some minutes for another one and then gives up. On a slow line the other one needs longer. */
async function installAfterOthers(install: ChromiumInstaller): Promise<void> {
  for (;;) {
    try {
      return await install();
    } catch (error) {
      if (!ANOTHER_INSTALLER_AT_WORK.test(errorText(error))) throw error;
    }
  }
}

let pendingInstall: Promise<void> | undefined;

/** One download at a time: callers that arrive while it runs share it, and the next failure may try again. */
export function installManagedChromiumOnce(install: ChromiumInstaller): Promise<void> {
  pendingInstall ??= installAfterOthers(install).finally(() => {
    pendingInstall = undefined;
  });
  return pendingInstall;
}

export async function launchWithManagedChromium<T>(launch: () => Promise<T>, install: ChromiumInstaller, isBeingInstalled: () => Promise<boolean>): Promise<T> {
  try {
    return await launch();
  } catch (error) {
    if (!isMissingManagedBrowser(error) && !(await isBeingInstalled())) throw error;
    await installManagedChromiumOnce(install);
    return launch();
  }
}
