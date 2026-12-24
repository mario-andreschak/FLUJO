import { useEffect, useState } from 'react';
import { useLatest } from '@/frontend/hooks/useLatest';

export interface GivenFiles {
  files: File[];
  /** Folders cannot be read as files. */
  hasFolder: boolean;
}

/** What a drop or a paste holds. Without files it is a text. */
export function filesOf(data: DataTransfer): GivenFiles {
  const items = [...data.items].filter(item => item.kind === 'file');
  const isFolder = (item: DataTransferItem) => item.webkitGetAsEntry?.()?.isDirectory ?? false;
  const files = items.filter(item => !isFolder(item)).map(item => item.getAsFile()).filter(file => file !== null);
  return { files, hasFolder: items.some(isFolder) };
}

/** Office programs put a picture of the text beside the text. The text is meant. */
export function isPastedText(data: DataTransfer): boolean {
  return !data.files.length || (data.types.includes('text/plain') && data.types.includes('text/html'));
}

const hasFiles = (event: DragEvent) => event.dataTransfer?.types.includes('Files') ?? false;

/** Files can be dropped anywhere on the page. Returns whether some are held over it. */
export function useDroppedFiles(onFiles: (given: GivenFiles) => void): boolean {
  const [isOver, setOver] = useState(false);
  const take = useLatest(onFiles);
  useEffect(() => {
    const over = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      event.dataTransfer!.dropEffect = 'copy';
      setOver(true);
    };
    const leave = (event: DragEvent) => { if (event.relatedTarget === null) setOver(false); };
    const drop = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      setOver(false);
      take.current(filesOf(event.dataTransfer!));
    };
    window.addEventListener('dragover', over);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragover', over);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('drop', drop);
    };
  }, [take]);
  return isOver;
}

export const canTakeScreenPicture = () => typeof navigator !== 'undefined' && navigator.mediaDevices?.getDisplayMedia !== undefined;

/** The browser asks which screen or window. Nothing when the person says no. */
export async function takeScreenPicture(name: string): Promise<File | undefined> {
  const stream = await navigator.mediaDevices.getDisplayMedia({ video: true }).catch(() => undefined);
  if (!stream) return undefined;
  try {
    const video = document.createElement('video');
    video.srcObject = stream;
    await video.play();
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext('2d')!.drawImage(video, 0, 0);
    const picture = await new Promise<Blob | null>(resolve => { canvas.toBlob(resolve, 'image/png'); });
    return picture ? new File([picture], `${name}.png`, { type: 'image/png' }) : undefined;
  } finally {
    stream.getTracks().forEach(track => track.stop());
  }
}
