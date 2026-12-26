import { readZipMembers, zipMemberChunks, type StoredZipMember, type ZipInput } from '@/backend/utils/zip/zipReader';
import { fileErrorCode } from '@/utils/transientFileRetry';
import { BACKUP_INFO, BACKUP_VERSION, BackupFileError, isRecord } from './layout';

export async function readJson(input: ZipInput, member: StoredZipMember): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of zipMemberChunks(input, member)) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export async function openBackup(input: ZipInput) {
  let members: Map<string, StoredZipMember>;
  try { members = new Map((await readZipMembers(input)).map(member => [member.name, member])); }
  catch (error) {
    if (fileErrorCode(error)) throw error;
    throw new BackupFileError('invalid', 'Invalid backup file');
  }
  const info = members.get(BACKUP_INFO);
  if (!info) throw new BackupFileError('invalid', 'Invalid backup file: missing metadata');
  const metadata = await readJson(input, info).catch(() => undefined);
  if (!isRecord(metadata)) throw new BackupFileError('invalid', 'Invalid backup metadata');
  if (Number.parseInt(String(metadata.version), 10) > Number.parseInt(BACKUP_VERSION, 10)) {
    throw new BackupFileError('newer', 'This backup was made by a newer FLUJO. Update FLUJO on this computer and try again.');
  }
  return { members, metadata };
}
