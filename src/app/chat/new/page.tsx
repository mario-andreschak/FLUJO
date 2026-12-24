import { ChatPage } from '@/frontend/chat/ChatPage';
import { TalkDemo } from '@/frontend/chat/talk/demo/TalkDemo';
import { isDemoName } from '@/frontend/chat/talk/demo/demoChats';

type Address = Promise<{ demo?: string | string[]; conversation?: string | string[] }>;

export default async function NewChatPage({ searchParams }: { searchParams: Address }) {
  const { demo, conversation } = await searchParams;
  if (typeof demo === 'string' && isDemoName(demo)) return <TalkDemo key={demo} name={demo} />;
  return <ChatPage chatId={typeof conversation === 'string' ? conversation : undefined} />;
}
