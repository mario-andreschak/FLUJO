const SYSTEMS: readonly [RegExp, string][] = [
  [/Android/, 'Android'], [/iPhone/, 'iPhone'], [/iPad/, 'iPad'], [/Windows/, 'Windows'], [/CrOS/, 'ChromeOS'], [/Macintosh/, 'Mac'], [/Linux/, 'Linux'],
];
/** Most browsers also name the ones they are made from, so the more special name comes first. */
const BROWSERS: readonly [RegExp, string][] = [
  [/Electron/, 'FLUJO'], [/Edg(?:e|A|iOS)?\//, 'Edge'], [/OPR\//, 'Opera'], [/SamsungBrowser\//, 'Samsung Internet'],
  [/Firefox\/|FxiOS\//, 'Firefox'], [/Chrome\/|CriOS\//, 'Chrome'], [/Safari\//, 'Safari'],
];

/** What a person calls the place where they signed in, such as "Android · Chrome", or nothing when the browser does not say. */
export function nameOfDevice(userAgent: string | null): string | undefined {
  const nameIn = (names: typeof SYSTEMS) => names.find(([pattern]) => pattern.test(userAgent ?? ''))?.[1];
  return [nameIn(SYSTEMS), nameIn(BROWSERS)].filter(Boolean).join(' · ') || undefined;
}
