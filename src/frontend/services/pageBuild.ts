let own: string | undefined;

/**
 * This page belongs to the FLUJO that made it. When another version answers, the page is loaded again where the person is;
 * where something typed is not saved yet, the browser asks first (`warnBeforeLeaving`).
 */
export function answeredBy(build: string | undefined): void {
  if (build === undefined) return;
  if (own !== undefined && own !== build) window.location.reload();
  own ??= build;
}
