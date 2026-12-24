import { notFound } from 'next/navigation';
import { ChatPage } from '@/frontend/chat/ChatPage';
import { isStartDemoName } from '@/frontend/chat/setup/demo/demos';
import { StartDemo } from '@/frontend/chat/StartDemo';
import { TalkDemo } from '@/frontend/chat/talk/demo/TalkDemo';
import { isDemoName } from '@/frontend/chat/talk/demo/demoChats';

export default async function NewChatPage({ searchParams }: { searchParams: Promise<{ demo?: string | string[] }> }) {
  const { demo } = await searchParams;
  if (demo === undefined) return <ChatPage />;
  if (typeof demo !== 'string') notFound();
  if (isStartDemoName(demo)) return <StartDemo key={demo} name={demo} />;
  if (!isDemoName(demo)) notFound();
  return <TalkDemo key={demo} name={demo} />;
}
