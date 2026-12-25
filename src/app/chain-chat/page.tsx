import { redirect } from 'next/navigation';
import { chatAddress, CONNECTED_CHATS } from '@/frontend/utils/chatAddresses';

/** The map of connected chats is in the details of a chat now. */
export default function ConnectedChatsPage() {
  redirect(chatAddress(undefined, { details: CONNECTED_CHATS }));
}
