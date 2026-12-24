import { notFound } from 'next/navigation';
import { DetailsDemo } from '@/frontend/chat/DetailsDemo';
import { TalkDemo } from '@/frontend/chat/talk/demo/TalkDemo';
import { isDemoName } from '@/frontend/chat/talk/demo/demoChats';

export default async function NewChatPage({ searchParams }: { searchParams: Promise<{ demo?: string | string[] }> }) {
  const { demo } = await searchParams;
  if (demo === 'details') return <DetailsDemo />;
  if (typeof demo !== 'string' || !isDemoName(demo)) notFound();
  return <TalkDemo key={demo} name={demo} />;
}
