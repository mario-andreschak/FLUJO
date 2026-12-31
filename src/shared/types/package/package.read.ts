/** Reading a package that another person, or another version of FLUJO, made. */
import get from 'lodash/get';
import { PACKAGE_SCHEMA_VERSION } from './constants';
import type { FlujoPackage } from './package';
import { flujoPackageSchema } from './package.schema';
import { validatePackage } from './package.serialize';

/**
 * - `not-a-package`: a file of something else.
 * - `newer`: its form came after this FLUJO.
 * - `older`: its form is from before packages.
 * - `broken`: a package, but parts of it are missing or wrong.
 */
export type PackageReadProblem = 'not-a-package' | 'newer' | 'older' | 'broken';

export type ReadPackage =
  | {
    ok: true;
    package: FlujoPackage;
    /** What this FLUJO does not know, and left out: the part it belongs to and the setting. */
    leftOut: Array<{ of: string; setting: string }>;
  }
  | { ok: false; problem: PackageReadProblem; errors: string[] };

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Settings a newer FLUJO wrote are left out and named, so that its package can still be used. */
export function readPackage(value: unknown): ReadPackage {
  if (!isObject(value) || !('schemaVersion' in value) || !Array.isArray(value.flows)) return { ok: false, problem: 'not-a-package', errors: [] };
  const version = Number(value.schemaVersion);
  if (version > PACKAGE_SCHEMA_VERSION) return { ok: false, problem: 'newer', errors: [] };
  if (value.schemaVersion !== PACKAGE_SCHEMA_VERSION) return { ok: false, problem: 'older', errors: [] };

  const known = structuredClone(value);
  const unknown = (flujoPackageSchema.safeParse(known).error?.issues ?? [])
    .flatMap((issue) => issue.code === 'unrecognized_keys' ? issue.keys.map((setting) => ({ path: issue.path, setting })) : []);
  const leftOut = unknown.map(({ path, setting }) => {
    const [list, index] = path;
    const part: unknown = list === 'modelExtras' && Array.isArray(known.models)
      ? known.models.find((m) => isObject(m) && m.id === index)
      : get(known, [list, index]);
    const flow: unknown = isObject(part) ? part.flow : undefined;
    const holder: unknown = get(known, path);
    if (isObject(holder)) delete holder[setting];
    return {
      of: isObject(part) ? String(part.displayName ?? part.name ?? (isObject(flow) ? flow.name ?? '' : '')) : '',
      setting,
    };
  });

  const result = validatePackage(known);
  return result.data
    ? { ok: true, package: result.data, leftOut }
    : { ok: false, problem: 'broken', errors: result.errors ?? [] };
}
