import { ChatPage } from '@/frontend/chat/ChatPage';
import { DetailsDemo } from '@/frontend/chat/DetailsDemo';
import { isStartDemoName } from '@/frontend/chat/setup/demo/demos';
import { StartDemo } from '@/frontend/chat/StartDemo';
import { TalkDemo } from '@/frontend/chat/talk/demo/TalkDemo';
import { isDemoName } from '@/frontend/chat/talk/demo/demoChats';

type Address = Promise<{ demo?: string | string[]; conversation?: string | string[] }>;

export default async function NewChatPage({ searchParams }: { searchParams: Address }) {
  const { demo, conversation } = await searchParams;
  if (typeof demo === 'string') {
    if (demo === 'details') return <DetailsDemo />;
    if (isStartDemoName(demo)) return <StartDemo key={demo} name={demo} />;
    if (isDemoName(demo)) return <TalkDemo key={demo} name={demo} />;
  }
  return <ChatPage chatId={typeof conversation === 'string' ? conversation : undefined} />;
}
