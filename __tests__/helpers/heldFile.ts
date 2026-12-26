import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';

/**
 * Keeps `file` from being changed or removed, as another program does that has it open (Windows), or a folder nobody may
 * write in (elsewhere). The function it returns lets it go.
 */
export async function holdFile(file: string): Promise<() => Promise<void>> {
  if (process.platform !== 'win32') {
    const folder = path.dirname(file);
    const { mode } = await fs.stat(folder);
    await fs.chmod(folder, 0o555);
    return () => fs.chmod(folder, mode);
  }
  const command = `$held = [IO.File]::Open('${file.replaceAll("'", "''")}', 'Open', 'Read', 'Read'); 'held'; [Console]::In.ReadLine() | Out-Null`;
  const holder = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { stdio: ['pipe', 'pipe', 'inherit'] });
  const isGone = new Promise<void>(resolve => { holder.once('exit', () => resolve()); });
  await new Promise<void>((resolve, reject) => {
    holder.stdout.once('data', () => resolve());
    holder.once('exit', () => reject(new Error(`${file} could not be held`)));
  });
  return () => {
    holder.stdin.end('\n');
    return isGone;
  };
}
