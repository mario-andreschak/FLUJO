import { redirect } from 'next/navigation';
import { ALL_CONNECTED } from '@/frontend/utils/chatAddresses';

/** The list shows the chats with helpers now, and the details of each all that belong together. */
export default function ConnectedChatsPage() {
  redirect(ALL_CONNECTED);
}
