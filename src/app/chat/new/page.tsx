import { notFound } from 'next/navigation';
import { TalkDemo } from '@/frontend/chat/talk/demo/TalkDemo';
import { isDemoName } from '@/frontend/chat/talk/demo/demoChats';

export default async function NewChatPage({ searchParams }: { searchParams: Promise<{ demo?: string | string[] }> }) {
  const { demo } = await searchParams;
  if (typeof demo !== 'string' || !isDemoName(demo)) notFound();
  return <TalkDemo key={demo} name={demo} />;
}
