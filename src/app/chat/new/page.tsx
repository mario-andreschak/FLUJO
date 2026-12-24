import { TalkDemo } from '@/frontend/chat/talk/TalkDemo';

export default async function NewChatTalkDemoPage({
  searchParams,
}: {
  searchParams: Promise<{
    demo?: string | string[];
    autostart?: string | string[];
  }>;
}) {
  const query = await searchParams;
  const demo = Array.isArray(query.demo) ? query.demo[0] : query.demo;
  const autostart = Array.isArray(query.autostart) ? query.autostart[0] : query.autostart;

  const name = demo ?? 'short';
  return <TalkDemo key={name} demo={name} autostart={autostart !== '0'} />;
}
