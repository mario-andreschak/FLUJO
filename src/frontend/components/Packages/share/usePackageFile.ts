import { useState } from 'react';
import { useDoing } from '@/frontend/chat/setup/useDoing';
import { getPackageService } from '@/frontend/services/packages';
import { getRegistryService } from '@/frontend/services/registry';
import type { PackageNote, PackageProblem } from '@/shared/types/package/build';
import type { ImportedMetadata } from '@/shared/types/package/package.import';
import type { RegistryPublishResult } from '@/shared/types/registry';
import type { PackageContents } from './usePackageContents';
import type { PrivateTexts } from './usePrivateTexts';

const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-.]+)?(?:\+[0-9A-Za-z-.]+)?$/;

/** Without a name from the person, the package is called like its only agent. */
interface About {
  name?: string;
  version: string;
  description: string;
  tags: string;
}

type Given = { fileName: string } | { published: RegistryPublishResult };
type Done = { notes: PackageNote[] } & (Given | { problems: PackageProblem[] });

function download(json: string, fileName: string) {
  const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

/** What a package is called, and where it goes: into a file or into the directory. */
export function usePackageFile(contents: PackageContents, texts: PrivateTexts) {
  const [typed, setAbout] = useState<About>({ version: '1.0.0', description: '', tags: '' });
  const [only, ...others] = contents.chosen.flowIds;
  const nameOfAgent = others.length === 0 ? contents.parts.value?.flowIds.find(({ id }) => id === only)?.label : undefined;
  const about = { ...typed, name: typed.name ?? nameOfAgent ?? '' };
  const [isTried, setTried] = useState(false);
  const [done, setDone] = useState<Done>();
  const doing = useDoing();
  const name = about.name.trim();
  const version = about.version.trim();
  const missing = { name: name === '', version: !SEMVER.test(version) };

  const make = async (give: (json: string) => Given | Promise<Given>): Promise<Done> => {
    const tags = about.tags.split(',').map(tag => tag.trim()).filter(Boolean);
    const { json, problems, notes } = await getPackageService().build(
      contents.chosen,
      { id: `pkg-${Date.now()}`, name, version, description: about.description.trim() || undefined, tags: tags.length ? tags : undefined },
      texts.accepted,
      (contents.found?.globals ?? []).map(entry => ({ ...entry, description: contents.descriptions[entry.name]?.trim() || entry.description })),
      [...contents.withoutKeys],
    );
    return json ? { ...await give(json), notes } : { problems, notes };
  };
  const finish = (work: () => Promise<Done>) => {
    setTried(true);
    setDone(undefined);
    if (missing.name || missing.version) return;
    void doing.run(work, setDone);
  };

  return {
    about,
    name,
    version,
    missing: isTried ? missing : { name: false, version: false },
    describe: (change: Partial<About>) => { setAbout(now => ({ ...now, ...change })); setDone(undefined); },
    takeOver: ({ tags, ...rest }: ImportedMetadata) => setAbout({ ...rest, tags: tags.join(', ') }),
    done,
    isBusy: doing.isBusy,
    failed: doing.failed,
    save: () => finish(() => make(json => {
      const fileName = `${name.replace(/[^A-Za-z0-9_.-]+/g, '-').replace(/^-+|-+$/g, '') || 'package'}-${version}.flujo-package.json`;
      download(json, fileName);
      return { fileName };
    })),
    publish: () => finish(() => make(async json => ({ published: await getRegistryService().publish(JSON.parse(json)) }))),
  };
}

export type PackageFile = ReturnType<typeof usePackageFile>;
