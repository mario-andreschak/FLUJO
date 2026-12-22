import path from 'node:path';
import { mcpAppRuntimeBrokerEnabled } from '@/shared/utils/mcpClientFeatures';
import fs, { constants } from 'node:fs';
import type { MCPStdioConfig } from '@/shared/types/mcp';
import { getCurrentWorkspace, getWorkspaceDataDir } from '@/utils/workspace';
import { getDataDir } from '@/utils/paths';
import { realpath } from '@/utils/realpath';
import { loadServerConfigs, saveConfig } from '../mcp/config';
import { withServerConfigTurn } from '../mcp/serverConfigTurn';
import { shippedDescriptorForConfig, shippedMcpAppRoot } from '../mcp/shippedServers';
import { bundledServerAddress } from '../mcp/bundledServerAddress';
import { inspectShippedWorkspaceProvenance } from '../mcp/shippedWorkspacePackages';
import { stdioLaunchForm } from '../mcp/launchForm';
import { resolveOwnerRequest, type OwnerRequestAuthorization } from './ownerAccess';
import { ownerPolicySchema } from './ownerCredentials';
import { previewPackageRunnerConsent } from './packageRunnerConsent';
import { trustedHostMcpPolicySchema } from './trustedHostMcp';
import { consentDiagnosticStage, BundledConsentDiagnostic, type ConsentDiagnosticStage } from './bundledConsentDiagnostic';
import { BUNDLED_FLUJO_WORKLOAD_PURPOSE, computeBundledFlujoWorkloadInventory } from '../mcp/bundledFlujoWorkloadInventory';
import { withPrivateApprovalLedgerLock } from './privateApprovalLedgerLock';
import { createOwnedPrivateApprovalStage } from './ownedPrivateApprovalStage';
import { fingerprintTrustedHostExecutableAsync, fingerprintTrustedHostSourceAsync, readPrivateApprovalAsync, readPrivateApprovalPairAsync,
  trustedHostApprovalsSchema, trustedHostEnvironment, trustedHostMcpPreviewDigestAsync,
  TRUSTED_HOST_RUNTIME_HOME_ENVIRONMENT_NAMES, sameTrustedHostConsent } from './trustedHostMcp';

export class BundledConsentError extends Error {
  constructor(readonly response: Response) { super('Bundled execution consent refused.'); }
}

const HOST_BINDINGS = ['PATH', 'PATHEXT', 'HOME', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA',
  'PROGRAMDATA', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_RUNTIME_DIR',
  'TMP', 'TEMP', 'TMPDIR', 'SHELL', 'COMSPEC', 'SYSTEMROOT', 'WINDIR', 'SYSTEMDRIVE', 'PROGRAMFILES', 'GH_CONFIG_DIR'];

/** An explicit authenticated operator may initialize an empty grant namespace. */
async function initializePrivateLedger(filename: string, request: Request, authorization: OwnerRequestAuthorization) {
  if (!path.isAbsolute(filename)) throw new Error('A protected absolute approval path is required.');
  try { await fs.promises.lstat(filename); return; }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  const resolved = path.resolve(filename), parent = path.dirname(resolved);
  const dataRoots = [path.resolve(getDataDir())];
  try { dataRoots.push(await fs.promises.realpath(dataRoots[0])); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  const resolvedCandidates = [resolved];
  try { resolvedCandidates.push(path.join(await fs.promises.realpath(parent), path.basename(resolved))); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  if (dataRoots.some(root => resolvedCandidates.some(candidate => {
    const relative = path.relative(root, candidate);
    return !relative || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
  }))) throw new Error('Approval authority must be outside workspace data.');
  const canonical = (value: string) => process.platform === 'win32' ? value.toLowerCase() : value;
  await consentDiagnosticStage('APPROVAL_SEED_PARENT', async () => {
    let current = parent;
    while (true) {
      const stat = await fs.promises.lstat(current);
      if (!stat.isDirectory() || stat.isSymbolicLink() || canonical(await realpath(current)) !== canonical(current)) {
        throw new Error('Approval parent must be canonical.');
      }
      const next = path.dirname(current);
      if (next === current) break;
      current = next;
    }
  });
  const owner = await consentDiagnosticStage('APPROVAL_SEED_OWNER', async () => {
    let ownerPhase: 'read' | 'schema' = 'read';
    try {
      const value = await readPrivateApprovalAsync(process.env.FLUJO_OWNER_AUTH_FILE, request.signal);
      ownerPhase = 'schema';
      return ownerPolicySchema.parse(value);
    } catch (error) {
      try { if (process.env.FLUJO_MCP_WORKLOAD_TRACE === '1') console.info('[approval-seed-owner]', 'refused', ownerPhase); } catch { /* Preserve the original failure. */ }
      throw error;
    }
  });
  const revoked = await authorization.recheck(); if (revoked) throw new BundledConsentError(revoked);
  if (owner.ownerId !== authorization.principal.ownerId || request.signal.aborted || filename !== process.env.FLUJO_MCP_TRUSTED_HOST_FILE) throw new Error('Approval authority changed.');
  let handle: fs.promises.FileHandle;
  try { handle = await fs.promises.open(resolved, constants.O_RDWR | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0), 0o600); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'EEXIST') return; throw error; }
  const content = Buffer.from(JSON.stringify({ schemaVersion: 1, ownerId: owner.ownerId, approvals: [] }));
  let initialized = false, failure: unknown, written: fs.BigIntStats | undefined;
  const stable = (value: fs.BigIntStats) => {
    const expected = written;
    return expected !== undefined && value.isFile() && !value.isSymbolicLink() && value.nlink === BigInt(1)
      && ['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs', 'mode', 'uid', 'gid', 'nlink'].every(field => value[field as keyof fs.BigIntStats] === expected[field as keyof fs.BigIntStats]);
  };
  const assertExactSeed = async () => {
    const bytes = Buffer.alloc(content.length + 1);
    try {
      if (!stable(await handle.stat({ bigint: true })) || !stable(await fs.promises.lstat(resolved, { bigint: true }))) throw new Error('Created approval seed identity changed.');
      const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
      if (bytesRead !== content.length || !bytes.subarray(0, bytesRead).equals(content)) throw new Error('Created approval seed bytes changed.');
      if (!stable(await handle.stat({ bigint: true })) || !stable(await fs.promises.lstat(resolved, { bigint: true }))) throw new Error('Created approval seed identity changed.');
    } finally { bytes.fill(0); }
  };
  try {
    await handle.writeFile(content); await handle.sync();
    written = await handle.stat({ bigint: true });
    await consentDiagnosticStage('APPROVAL_SEED_IDENTITY', assertExactSeed);
    const observed = await consentDiagnosticStage('APPROVAL_SEED_AUTHORITY', async () =>
      trustedHostApprovalsSchema.parse(await readPrivateApprovalAsync(resolved, request.signal)));
    const current = await handle.stat({ bigint: true }), named = await fs.promises.lstat(resolved, { bigint: true });
    if (!stable(current) || !stable(named) || observed.ownerId !== owner.ownerId || observed.approvals.length) throw new Error('Created approval ledger changed.');
    await consentDiagnosticStage('APPROVAL_SEED_IDENTITY', assertExactSeed);
    const finalOwner = await authorization.recheck(); if (finalOwner) throw new BundledConsentError(finalOwner);
    if (request.signal.aborted || filename !== process.env.FLUJO_MCP_TRUSTED_HOST_FILE) throw new Error('Approval initialization retired.');
    initialized = true;
  } catch (error) { failure = error; throw error; }
  finally {
    const cleanupErrors: unknown[] = [];
    try {
      if (!initialized) {
        const held = await handle.stat({ bigint: true });
        const named = await fs.promises.lstat(resolved, { bigint: true }).catch(error => { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error; });
        if (named && stable(held) && stable(named)) {
          const bytes = Buffer.alloc(content.length + 1);
          try {
            const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
            if (bytesRead === content.length && bytes.subarray(0, bytesRead).equals(content)
                && stable(await handle.stat({ bigint: true })) && stable(await fs.promises.lstat(resolved, { bigint: true }))) await fs.promises.unlink(resolved);
          } finally { bytes.fill(0); }
        }
      }
    } catch (error) { cleanupErrors.push(error); }
    content.fill(0);
    try { await handle.close(); } catch (error) { cleanupErrors.push(error); }
    if (cleanupErrors.length) throw new AggregateError(failure === undefined ? cleanupErrors : [failure, ...cleanupErrors], 'Approval initialization cleanup failed.', { cause: failure ?? cleanupErrors[0] });
  }
}

export async function previewBundledHostConsent(serverName: string, options: { runtimeHome: 'host' | 'isolated' }) {
  return consentDiagnosticStage('CONFIG', async () => {
  if (!['host', 'isolated'].includes(options.runtimeHome)) throw new Error('Invalid runtime home selection.');
  const current = await loadServerConfigs();
  if (!Array.isArray(current)) throw new Error('Authoritative MCP configuration unavailable.');
  const stored = current.find(item => item.name === serverName);
  if (!stored || stored.transport !== 'stdio' || stored.disabled || stored.isolation !== undefined
      || stored._buildCommand || stored._installCommand) throw new Error('This server has no fixed bundled runtime proposal.');
  if (stored.trustedHost !== undefined) {
    const requested = trustedHostMcpPolicySchema.parse(stored.trustedHost);
    if (requested.packageRunner) return previewPackageRunnerConsent(stored, options.runtimeHome);
  }
  const descriptor = shippedDescriptorForConfig(stored);
  if (!descriptor) throw new Error('Unknown installed package.');
  const revision = await inspectShippedWorkspaceProvenance(getWorkspaceDataDir(), descriptor.packageDirectory, shippedMcpAppRoot());
  const entryPoint = path.join(revision.sourceRoot, 'dist', 'index.js');
  const originalArgs = stored.args ?? [];
  if (!['node', process.execPath].includes(stored.command) || originalArgs.length < 1
      || path.resolve(revision.sourceRoot, originalArgs[0]) !== entryPoint) throw new Error('The stored command differs from the fixed installed entry.');
  const environment = Object.fromEntries(trustedHostEnvironment(stored));
  if (Object.keys(environment).some(name => ['FLUJO_SNAPSHOT_CONTROL_TOKEN', 'PERSONA_GOAL_ENDURANCE_FIXTURE_TOKEN', 'FLUJO_WORKER_MODE',
    'FLUJO_MCP_WORKLOAD_TOKEN', 'FLUJO_MCP_WORKLOAD_AUDIENCE'].includes(name.toUpperCase()))) throw new Error('Persisted runtime credentials are forbidden.');
  if (descriptor.packageDirectory === 'bash' && options.runtimeHome === 'host') {
    for (const key of HOST_BINDINGS) {
      for (const name of Object.keys(environment)) if (name.toUpperCase() === key) delete environment[name];
      const actual = Object.entries(process.env).find(([name]) => name.toUpperCase() === key);
      if (actual?.[1] !== undefined) environment[actual[0]] = actual[1];
    }
  }
  for (const name of Object.keys(environment)) if (['FLUJO_DATA_DIR', 'FLUJO_PARENT_DATA_DIR', 'FLUJO_WORKSPACE'].includes(name.toUpperCase())) delete environment[name];
  environment.FLUJO_DATA_DIR = getWorkspaceDataDir(); environment.FLUJO_PARENT_DATA_DIR = getDataDir(); environment.FLUJO_WORKSPACE = getCurrentWorkspace();
  const address = bundledServerAddress(environment.FLUJO_BASE_URL);
  if (address) environment.FLUJO_BASE_URL = address;
  if (process.platform === 'win32') {
    for (const key of ['SYSTEMROOT', 'COMSPEC']) for (const name of Object.keys(environment)) if (name.toUpperCase() === key) delete environment[name];
    if (!process.env.SystemRoot) throw new Error('Required Windows runtime environment unavailable.');
    environment.SystemRoot = process.env.SystemRoot;
    if (process.env.ComSpec) environment.ComSpec = process.env.ComSpec;
  }
  const environmentNames = [...Object.keys(environment),
    ...(options.runtimeHome === 'isolated' ? TRUSTED_HOST_RUNTIME_HOME_ENVIRONMENT_NAMES : []),
    ...(mcpAppRuntimeBrokerEnabled(stored) ? ['FLUJO_MCP_APP_RUNTIME_REGISTER_URL', 'FLUJO_MCP_APP_RUNTIME_REGISTER_TOKEN'] : []),
    ...(descriptor.packageDirectory === 'flujo' ? ['FLUJO_WORKER_MODE', 'FLUJO_SNAPSHOT_CONTROL_TOKEN',
      'FLUJO_MCP_WORKLOAD_TOKEN', 'FLUJO_MCP_WORKLOAD_AUDIENCE'] : [])];
  const workload = descriptor.packageDirectory === 'flujo'
    ? { purpose: BUNDLED_FLUJO_WORKLOAD_PURPOSE, inventory: [...await computeBundledFlujoWorkloadInventory()] } : undefined;
  const config: MCPStdioConfig = { ...stored, command: process.execPath, args: [entryPoint, ...originalArgs.slice(1)],
    cwd: revision.sourceRoot, rootPath: revision.sourceRoot, env: environment, runtimeHomeMode: options.runtimeHome,
    trustedHost: { schemaVersion: 1, kind: 'trusted-host', privileges: 'owner-account', runtime: 'node', runtimeHome: options.runtimeHome,
      entryPoint, sourceRoot: revision.sourceRoot, sourceDigest: await consentDiagnosticStage('SOURCE_FINGERPRINT', () => fingerprintTrustedHostSourceAsync(revision.sourceRoot, undefined, revision.dependencyLinks)),
      executableDigest: await consentDiagnosticStage('EXEC_FINGERPRINT', () => fingerprintTrustedHostExecutableAsync(process.execPath)), environmentNames: [...new Set(environmentNames)],
      bundledInstallation: { packageDirectory: descriptor.packageDirectory as 'flujo' | 'filesystem' | 'bash' | 'browser',
        installationRoot: revision.installation, dependencyNamespaceRoot: revision.dependencyNamespaceRoot,
        assetDigest: revision.assetDigest, dependencyGraphDigest: revision.dependencyGraph.digest,
        dependencyDirectories: revision.dependencies.map(item => item.directory), dependencyLinks: revision.dependencyLinks,
        ...(workload ? { workload } : {}) } } };
  return { config, policyDigest: await consentDiagnosticStage('CONSENT_DIGEST', async () => trustedHostMcpPreviewDigestAsync(await stdioLaunchForm(config))), revision, storedConfig: structuredClone(stored) };
  });
}

/** An actual private owner bearer approves a recomputed exact proposal, never an imported attestation. */
export async function approveBundledHostConsent(request: Request, serverName: string,
  options: { runtimeHome: 'host' | 'isolated'; reviewedDigest: string; expiresAt: number }) {
  const owner = await resolveOwnerRequest(request, ['control:admin', 'mcp:access', 'secrets:read'], { requireBearer: true });
  if (!owner.ok) throw new BundledConsentError(owner.response);
  const filename = process.env.FLUJO_MCP_TRUSTED_HOST_FILE;
  if (!filename) throw new Error('A protected approval file is required.');
  let diagnostic: ConsentDiagnosticStage = 'APPROVAL_INITIALIZE';
  try {
    await initializePrivateLedger(filename, request, owner.authorization);
    diagnostic = 'APPROVAL_LOCK';
    return await withPrivateApprovalLedgerLock(filename, request.signal, async () => {
      const revoked = await owner.authorization.recheck(); if (revoked) throw new BundledConsentError(revoked);
      if (filename !== process.env.FLUJO_MCP_TRUSTED_HOST_FILE) throw new Error('Captured approval ledger changed.');
      return approveBundledHostConsentLocked(request, serverName, options, filename);
    });
  } catch (error) {
    if (error instanceof BundledConsentError || error instanceof BundledConsentDiagnostic) throw error;
    throw new BundledConsentDiagnostic(diagnostic, error);
  }
}

async function approveBundledHostConsentLocked(request: Request, serverName: string,
  options: { runtimeHome: 'host' | 'isolated'; reviewedDigest: string; expiresAt: number }, filename: string) {
  let diagnostic: ConsentDiagnosticStage = 'APPROVAL_REQUEST';
  try {
    const resolution = await resolveOwnerRequest(request, ['control:admin', 'mcp:access', 'secrets:read'], { requireBearer: true });
    if (!resolution.ok) throw new BundledConsentError(resolution.response);
    const authorization = resolution.authorization;
    const workspace = getCurrentWorkspace();
    if (!/^[a-f0-9]{64}$/.test(options.reviewedDigest) || !Number.isSafeInteger(options.expiresAt)
        || options.expiresAt <= Date.now() || options.expiresAt > Date.now() + 30 * 24 * 60 * 60 * 1000) throw new Error('Invalid consent request.');
    diagnostic = 'APPROVAL_PROPOSAL';
    const proposal = await previewBundledHostConsent(serverName, options);
    if (proposal.policyDigest !== options.reviewedDigest) throw new Error('The reviewed proposal changed.');
    if (!path.isAbsolute(filename) || filename !== process.env.FLUJO_MCP_TRUSTED_HOST_FILE) throw new Error('A separately protected approval file is required.');
    diagnostic = 'APPROVAL_AUTHORITY';
    const [ownerValue, approvalValue] = await readPrivateApprovalPairAsync(process.env.FLUJO_OWNER_AUTH_FILE, filename, request.signal);
    const owner = ownerPolicySchema.parse(ownerValue);
    const previous = trustedHostApprovalsSchema.parse(approvalValue);
    if (previous.ownerId !== owner.ownerId || owner.ownerId !== authorization.principal.ownerId) throw new Error('Approval authority changed.');
    const next = trustedHostApprovalsSchema.parse({ ...previous, approvals: [
      ...previous.approvals.filter(item => item.workspace !== workspace || item.serverName !== serverName),
      { workspace, serverName, policyDigest: proposal.policyDigest, expiresAt: options.expiresAt },
    ] });
    diagnostic = 'APPROVAL_STAGE';
    const stage = await createOwnedPrivateApprovalStage(filename, next, request.signal);
    let primaryError: unknown;
    let failed = false;
    try {
      diagnostic = 'APPROVAL_RECHECK';
      const revoked = await authorization.recheck(); if (revoked) throw new BundledConsentError(revoked);
      if (request.signal.aborted || workspace !== getCurrentWorkspace()) throw new Error('Consent request retired.');
      const finalProposal = await previewBundledHostConsent(serverName, options);
      if (!sameTrustedHostConsent(finalProposal.config, proposal.config) || finalProposal.policyDigest !== proposal.policyDigest) throw new Error('The installed revision changed.');
      const latest = trustedHostApprovalsSchema.parse(await readPrivateApprovalAsync(filename, request.signal));
      if (JSON.stringify(latest) !== JSON.stringify(previous)) throw new Error('Approval ledger changed concurrently.');
      diagnostic = 'APPROVAL_CONFIG';
      const result = await withServerConfigTurn(async (turn) => {
      const configs = await loadServerConfigs();
      if (!Array.isArray(configs)) throw new Error('Authoritative MCP configuration unavailable.');
      if (JSON.stringify(configs.find(item => item.name === serverName)) !== JSON.stringify(proposal.storedConfig)) throw new Error('Stored configuration changed before approval.');
      const beforeSave = await authorization.recheck(); if (beforeSave) throw new BundledConsentError(beforeSave);
      diagnostic = 'APPROVAL_SAVE';
      return saveConfig(new Map(configs.map(item => [item.name, item.name === serverName ? proposal.config : item])), turn);
      });
      if (!result.success) throw new Error('Approved configuration could not be saved.');
      diagnostic = 'APPROVAL_PUBLICATION';
      const beforePublication = trustedHostApprovalsSchema.parse(await readPrivateApprovalAsync(filename, request.signal));
      if (JSON.stringify(beforePublication) !== JSON.stringify(previous)) throw new Error('Approval ledger changed before publication.');
      const beforePublish = await authorization.recheck(); if (beforePublish) throw new BundledConsentError(beforePublish);
      if (request.signal.aborted || workspace !== getCurrentWorkspace()) throw new Error('Consent request retired.');
      await stage.publish(filename, async () => {
        const finalOwner = await authorization.recheck(); if (finalOwner) throw new BundledConsentError(finalOwner);
        if (workspace !== getCurrentWorkspace() || filename !== process.env.FLUJO_MCP_TRUSTED_HOST_FILE) throw new Error('Approval authority changed.');
      });
      return proposal;
    } catch (error) {
      failed = true;
      primaryError = error;
      throw error;
    } finally {
      try { await stage.dispose(); }
      catch (cleanup) {
        throw new BundledConsentDiagnostic('APPROVAL_DISPOSE', failed
          ? new AggregateError([primaryError, cleanup], 'Approval and owned-stage cleanup failed.') : cleanup);
      }
    }
  } catch (error) {
    if (error instanceof BundledConsentError || error instanceof BundledConsentDiagnostic) throw error;
    throw new BundledConsentDiagnostic(diagnostic, error);
  }
}

export async function revokeBundledHostConsent(request: Request, serverName: string) {
  const resolution = await resolveOwnerRequest(request, ['control:admin', 'mcp:access', 'secrets:read'], { requireBearer: true });
  if (!resolution.ok) throw new BundledConsentError(resolution.response);
  const filename = process.env.FLUJO_MCP_TRUSTED_HOST_FILE;
  if (!filename) throw new Error('A protected approval file is required.');
  const workspace = getCurrentWorkspace();
  return withPrivateApprovalLedgerLock(filename, request.signal, async () => {
    const [ownerValue, approvalValue] = await readPrivateApprovalPairAsync(process.env.FLUJO_OWNER_AUTH_FILE, filename, request.signal);
    const owner = ownerPolicySchema.parse(ownerValue);
    const previous = trustedHostApprovalsSchema.parse(approvalValue);
    if (owner.ownerId !== resolution.authorization.principal.ownerId || previous.ownerId !== owner.ownerId) throw new Error('Approval authority changed.');
    const next = { ...previous, approvals: previous.approvals.filter(item => item.workspace !== workspace || item.serverName !== serverName) };
    const stage = await createOwnedPrivateApprovalStage(filename, next, request.signal);
    try {
      const current = trustedHostApprovalsSchema.parse(await readPrivateApprovalAsync(filename, request.signal));
      if (JSON.stringify(current) !== JSON.stringify(previous)) throw new Error('Approval ledger changed.');
      const revoked = await resolution.authorization.recheck(); if (revoked) throw new BundledConsentError(revoked);
      if (request.signal.aborted || workspace !== getCurrentWorkspace() || filename !== process.env.FLUJO_MCP_TRUSTED_HOST_FILE) throw new Error('Revocation retired.');
      await stage.publish(filename, async () => {
        const finalOwner = await resolution.authorization.recheck(); if (finalOwner) throw new BundledConsentError(finalOwner);
        if (workspace !== getCurrentWorkspace() || filename !== process.env.FLUJO_MCP_TRUSTED_HOST_FILE) throw new Error('Approval authority changed.');
      });
      return { revoked: true, serverName, workspace };
    } finally { await stage.dispose(); }
  });
}
