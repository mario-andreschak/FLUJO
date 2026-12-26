import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';
import { RUNTIME_ENVIRONMENT_DEFINITIONS, RUNTIME_ENVIRONMENT_NAMES, type ValueProblem } from '@/shared/runtimeEnvironment';
import {
  problemHere,
  readRuntimeEnvironmentFile,
  saveRuntimeValue,
  writeRuntimeEnvironmentFile,
} from '@/backend/services/runtimeEnvironment';
import { startNews } from '@/backend/services/theStart';
import { isUsableSandboxAddress, SANDBOX_PUBLIC_URL_ENV } from '@/backend/mcpApps/sandboxServer';
import { readJsonBody } from '@/utils/http/jsonBody';
import { requestOrigin } from '@/utils/http/requestOrigin';
import { refusal, type Refusal } from '@/shared/refusal';
import { tellChangeEverywhere } from '@/utils/workspaceChanges';

// FLUJO_INSTALLATION_WIDE_ROUTE: edits launcher environment for the whole process.

const NOT_FITTING: Readonly<Record<ValueProblem, Refusal>> = {
  invalid: refusal('start-invalid', 'A port is a number from 1 to 65535.'),
  taken: refusal('start-taken', 'Another program on this computer uses this port.'),
  notAllowed: refusal('start-notAllowed', 'Only the administrator of this computer may use this port.'),
  address: refusal('start-address', 'This is not a full address.'),
  addresses: refusal('start-addresses', 'One of these is not a full address.'),
  folder: refusal('start-folder', 'This is not the whole path of a folder.'),
  folders: refusal('start-folders', 'One of these is not the whole path of a folder.'),
  file: refusal('start-file', 'There is no such file on this computer.'),
  reach: refusal('start-reach', 'This can be localhost, network or public.'),
  zeroOrOne: refusal('start-zeroOrOne', 'This is 0 or 1.'),
  nodeOptions: refusal('start-nodeOptions', 'Node.js does not start with these options.'),
};

export async function GET(request: NextRequest) {
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  const locked = await assertUnlocked();
  if (locked) return locked;

  const state = await readRuntimeEnvironmentFile();
  const active = Object.fromEntries(RUNTIME_ENVIRONMENT_DEFINITIONS.flatMap((definition) => {
    const value = process.env[definition.name];
    if (value === undefined) return [];
    return [[definition.name, definition.sensitive ? '********' : value]];
  }));
  return NextResponse.json({
    definitions: RUNTIME_ENVIRONMENT_DEFINITIONS,
    configured: Object.fromEntries(Object.entries(state.configured).map(([name, value]) => [
      name,
      RUNTIME_ENVIRONMENT_DEFINITIONS.find((definition) => definition.name === name)?.sensitive
        ? '********'
        : value,
    ])),
    active,
    file: state.path,
    isWindows: process.platform === 'win32',
    start: startNews(state.configured),
  }, { headers: { 'Cache-Control': 'no-store' } });
}

export async function PUT(request: NextRequest) {
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  const locked = await assertUnlocked();
  if (locked) return locked;

  try {
    const jsonBody = await readJsonBody(request);
    if (!jsonBody.ok) return jsonBody.response;
    const body = jsonBody.value as { values?: Record<string, unknown> };
    if (!body.values || typeof body.values !== 'object' || Array.isArray(body.values)) {
      return NextResponse.json({ error: 'values must be an object' }, { status: 400 });
    }
    // A masked secret means "leave it unchanged", never persist the placeholder.
    const current = (await readRuntimeEnvironmentFile()).configured;
    const values = { ...body.values };
    for (const definition of RUNTIME_ENVIRONMENT_DEFINITIONS) {
      if (definition.sensitive && values[definition.name] === '********') {
        if (current[definition.name] !== undefined) values[definition.name] = current[definition.name];
        else delete values[definition.name];
      }
    }
    for (const [name, value] of Object.entries(values)) {
      const problem = typeof value === 'string' && value !== current[name] ? await problemHere(name, value) : undefined;
      if (problem) return NextResponse.json({ ...NOT_FITTING[problem], name }, { status: 400 });
    }
    await writeRuntimeEnvironmentFile(values);
    tellChangeEverywhere('versions');
    return NextResponse.json({ success: true, restartRequired: true });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Could not save runtime environment' },
      { status: 400 },
    );
  }
}

/** Change one value. An address that FLUJO reads on every use works without a restart. */
export async function PATCH(request: NextRequest) {
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  const locked = await assertUnlocked();
  if (locked) return locked;

  const jsonBody = await readJsonBody(request);
  if (!jsonBody.ok) return jsonBody.response;
  const { name, value, page } = (jsonBody.value ?? {}) as { name?: unknown; value?: unknown; page?: unknown };
  if (typeof name !== 'string' || !RUNTIME_ENVIRONMENT_NAMES.has(name) || typeof value !== 'string') {
    return NextResponse.json({ error: 'name must be a value of the runtime environment, and value its text' }, { status: 400 });
  }
  const isMaskedSecret = value === '********' && RUNTIME_ENVIRONMENT_DEFINITIONS.some((definition) => definition.name === name && definition.sensitive);
  if (isMaskedSecret) return NextResponse.json({ success: true });
  const pageOrigin = typeof page === 'string' && URL.canParse(page) ? page : requestOrigin(request);
  if (name === SANDBOX_PUBLIC_URL_ENV && value.trim() && !isUsableSandboxAddress(value, pageOrigin)) {
    return NextResponse.json(refusal('address-unusable', 'App views cannot use this address.'), { status: 400 });
  }
  const result = await saveRuntimeValue(name, value);
  if (result === 'set-by-administrator') {
    return NextResponse.json(refusal(result, 'This was given where FLUJO is started, so it cannot be changed here.'), { status: 409 });
  }
  if (result !== 'saved') return NextResponse.json(NOT_FITTING[result], { status: 400 });
  tellChangeEverywhere('versions');
  return NextResponse.json({ success: true });
}
